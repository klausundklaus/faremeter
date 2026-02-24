#!/usr/bin/env pnpm tsx

import t from "tap";
import { isValidTransaction } from "./verify";
import {
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import {
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type CompilableTransactionMessage,
  type Instruction,
  type KeyPairSigner,
  type Address,
} from "@solana/kit";
import type { Blockhash } from "@solana/rpc-types";
import type { x402PaymentRequirements } from "@faremeter/types/x402v2";
import {
  LIGHT_TOKEN_PROGRAM_ADDRESS,
  findLightTokenAta,
} from "./light-token";

function createRequirements(
  overrides: Partial<x402PaymentRequirements> & {
    amount: string;
    payTo: string;
    asset: string;
    extra: { feePayer: string };
  },
): x402PaymentRequirements {
  return {
    scheme: "exact",
    network: "solana-devnet",
    maxTimeoutSeconds: 30,
    ...overrides,
  };
}

const LIGHTHOUSE_PROGRAM_ADDRESS = address(
  "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95",
);

const FAKE_BLOCKHASH =
  "EETubP46DHLkT9hAFKy4x2BoFUqUFvKjiiNVY3CaYRi3" as Blockhash;

function buildTxMessage(
  instructions: Instruction[],
  feePayer: KeyPairSigner,
): CompilableTransactionMessage {
  return pipe(
    createTransactionMessage({ version: 0 }),
    (msg) => setTransactionMessageFeePayer(feePayer.address, msg),
    (msg) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: FAKE_BLOCKHASH, lastValidBlockHeight: 1000n },
        msg,
      ),
    (msg) => appendTransactionMessageInstructions(instructions, msg),
  );
}

function makeLighthouseIx(data?: number[]): Instruction {
  return {
    programAddress: LIGHTHOUSE_PROGRAM_ADDRESS,
    data: new Uint8Array(data ?? [0]),
  };
}

function buildLightTokenTransferIx(args: {
  source: Address;
  destination: Address;
  authority: Address;
  amount: bigint;
}): Instruction {
  const data = new Uint8Array(9);
  data[0] = 3;
  const view = new DataView(data.buffer);
  view.setBigUint64(1, args.amount, true);
  return {
    programAddress: LIGHT_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: args.source, role: 1 },
      { address: args.destination, role: 1 },
      { address: args.authority, role: 0 },
      { address: address("11111111111111111111111111111111"), role: 0 },
    ],
    data,
  };
}

function buildLightTokenTransferCheckedIx(args: {
  source: Address;
  mint: Address;
  destination: Address;
  authority: Address;
  amount: bigint;
  decimals: number;
}): Instruction {
  const data = new Uint8Array(10);
  data[0] = 12;
  const view = new DataView(data.buffer);
  view.setBigUint64(1, args.amount, true);
  data[9] = args.decimals;
  return {
    programAddress: LIGHT_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: args.source, role: 1 },
      { address: args.mint, role: 0 },
      { address: args.destination, role: 1 },
      { address: args.authority, role: 0 },
      { address: address("11111111111111111111111111111111"), role: 0 },
    ],
    data,
  };
}

function buildLightTokenAtaCreateIx(args: {
  owner: Address;
  mint: Address;
  feePayer: Address;
  ata: Address;
}): Instruction {
  return {
    programAddress: LIGHT_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: args.owner, role: 0 },
      { address: args.mint, role: 0 },
      { address: args.feePayer, role: 0 },
      { address: args.ata, role: 1 },
      { address: address("11111111111111111111111111111111"), role: 0 },
    ],
    data: new Uint8Array([102]),
  };
}

async function createFixtures() {
  const facilitator = await generateKeyPairSigner();
  const sender = await generateKeyPairSigner();
  const receiver = await generateKeyPairSigner();
  const mint = await generateKeyPairSigner();

  const senderATA = await findLightTokenAta(sender.address, mint.address);
  const receiverATA = await findLightTokenAta(receiver.address, mint.address);
  const facilitatorATA = await findLightTokenAta(
    facilitator.address,
    mint.address,
  );

  const amount = 1_000_000n;
  const decimals = 6;

  const requirements = createRequirements({
    amount: amount.toString(),
    payTo: receiver.address.toString(),
    asset: mint.address.toString(),
    extra: {
      feePayer: facilitator.address.toString(),
    },
  });

  const computeLimitIx = getSetComputeUnitLimitInstruction({
    units: 50_000,
  });
  const computePriceIx = getSetComputeUnitPriceInstruction({
    microLamports: 1n,
  });

  const transferIx = buildLightTokenTransferIx({
    source: senderATA,
    destination: receiverATA,
    authority: sender.address,
    amount,
  });

  const transferCheckedIx = buildLightTokenTransferCheckedIx({
    source: senderATA,
    mint: mint.address,
    destination: receiverATA,
    authority: sender.address,
    amount,
    decimals,
  });

  return {
    facilitator,
    sender,
    receiver,
    mint,
    senderATA,
    receiverATA,
    facilitatorATA,
    amount,
    decimals,
    requirements,
    computeLimitIx,
    computePriceIx,
    transferIx,
    transferCheckedIx,
  };
}

await t.test("Light Token isValidTransaction", async (t) => {
  await t.test(
    "accepts valid 3-ix tx with Light Token transfer (disc 3)",
    async (t) => {
      const f = await createFixtures();
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, f.transferIx],
        f.facilitator,
      );
      const result = await isValidTransaction(
        txMsg,
        f.requirements,
        f.facilitator.address,
      );
      t.ok(result);
      t.equal(result && result.payer, f.sender.address);
      t.end();
    },
  );

  await t.test(
    "accepts valid 3-ix tx with Light Token transfer_checked (disc 12)",
    async (t) => {
      const f = await createFixtures();
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, f.transferCheckedIx],
        f.facilitator,
      );
      const result = await isValidTransaction(
        txMsg,
        f.requirements,
        f.facilitator.address,
      );
      t.ok(result);
      t.equal(result && result.payer, f.sender.address);
      t.end();
    },
  );

  await t.test(
    "accepts valid 4-ix tx with ATA creation (disc 102) + transfer (disc 3)",
    async (t) => {
      const f = await createFixtures();
      const ataCreateIx = buildLightTokenAtaCreateIx({
        owner: f.receiver.address,
        mint: f.mint.address,
        feePayer: f.sender.address,
        ata: f.receiverATA,
      });
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, ataCreateIx, f.transferIx],
        f.facilitator,
      );
      const result = await isValidTransaction(
        txMsg,
        f.requirements,
        f.facilitator.address,
      );
      t.ok(result);
      t.equal(result && result.payer, f.sender.address);
      t.end();
    },
  );

  await t.test(
    "accepts valid tx with trailing Lighthouse instructions",
    async (t) => {
      const f = await createFixtures();
      const txMsg = buildTxMessage(
        [
          f.computeLimitIx,
          f.computePriceIx,
          f.transferIx,
          makeLighthouseIx([1]),
          makeLighthouseIx([2]),
        ],
        f.facilitator,
      );
      const result = await isValidTransaction(
        txMsg,
        f.requirements,
        f.facilitator.address,
      );
      t.ok(result);
      t.equal(result && result.payer, f.sender.address);
      t.end();
    },
  );

  await t.test(
    "rejects transaction where facilitator is transfer authority",
    async (t) => {
      const f = await createFixtures();
      const badIx = buildLightTokenTransferIx({
        source: f.senderATA,
        destination: f.receiverATA,
        authority: f.facilitator.address,
        amount: f.amount,
      });
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, badIx],
        f.facilitator,
      );
      t.equal(
        await isValidTransaction(txMsg, f.requirements, f.facilitator.address),
        false,
      );
      t.end();
    },
  );

  await t.test(
    "rejects transaction where source is facilitator ATA",
    async (t) => {
      const f = await createFixtures();
      const badIx = buildLightTokenTransferIx({
        source: f.facilitatorATA,
        destination: f.receiverATA,
        authority: f.sender.address,
        amount: f.amount,
      });
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, badIx],
        f.facilitator,
      );
      t.equal(
        await isValidTransaction(txMsg, f.requirements, f.facilitator.address),
        false,
      );
      t.end();
    },
  );

  await t.test("rejects transaction with wrong amount", async (t) => {
    const f = await createFixtures();
    const badIx = buildLightTokenTransferIx({
      source: f.senderATA,
      destination: f.receiverATA,
      authority: f.sender.address,
      amount: f.amount + 1n,
    });
    const txMsg = buildTxMessage(
      [f.computeLimitIx, f.computePriceIx, badIx],
      f.facilitator,
    );
    t.equal(
      await isValidTransaction(txMsg, f.requirements, f.facilitator.address),
      false,
    );
    t.end();
  });

  await t.test(
    "rejects transaction with wrong mint (disc 12)",
    async (t) => {
      const f = await createFixtures();
      const wrongMint = await generateKeyPairSigner();
      const badIx = buildLightTokenTransferCheckedIx({
        source: f.senderATA,
        mint: wrongMint.address,
        destination: f.receiverATA,
        authority: f.sender.address,
        amount: f.amount,
        decimals: f.decimals,
      });
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, badIx],
        f.facilitator,
      );
      t.equal(
        await isValidTransaction(txMsg, f.requirements, f.facilitator.address),
        false,
      );
      t.end();
    },
  );

  await t.test("rejects transaction with wrong destination", async (t) => {
    const f = await createFixtures();
    const wrongReceiver = await generateKeyPairSigner();
    const wrongReceiverATA = await findLightTokenAta(
      wrongReceiver.address,
      f.mint.address,
    );
    const badIx = buildLightTokenTransferIx({
      source: f.senderATA,
      destination: wrongReceiverATA,
      authority: f.sender.address,
      amount: f.amount,
    });
    const txMsg = buildTxMessage(
      [f.computeLimitIx, f.computePriceIx, badIx],
      f.facilitator,
    );
    t.equal(
      await isValidTransaction(txMsg, f.requirements, f.facilitator.address),
      false,
    );
    t.end();
  });

  await t.test(
    "rejects transaction where facilitator pays for ATA creation",
    async (t) => {
      const f = await createFixtures();
      const ataCreateIx = buildLightTokenAtaCreateIx({
        owner: f.receiver.address,
        mint: f.mint.address,
        feePayer: f.facilitator.address,
        ata: f.receiverATA,
      });
      const txMsg = buildTxMessage(
        [f.computeLimitIx, f.computePriceIx, ataCreateIx, f.transferIx],
        f.facilitator,
      );
      t.equal(
        await isValidTransaction(txMsg, f.requirements, f.facilitator.address),
        false,
      );
      t.end();
    },
  );

  t.end();
});
