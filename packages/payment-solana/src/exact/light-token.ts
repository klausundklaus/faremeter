import {
  address,
  getProgramDerivedAddress,
  getAddressEncoder,
  type Address,
  type Instruction,
} from "@solana/kit";
import { logger } from "./logger";

export const LIGHT_TOKEN_PROGRAM_ADDRESS = address(
  "cTokenmWW8bLPjZEBAUgYy3zKxQZW6VKi7bqNFEVv3m",
);

const TRANSFER_DISCRIMINATOR = 3;
const TRANSFER_CHECKED_DISCRIMINATOR = 12;
const CREATE_ATA_IDEMPOTENT_DISCRIMINATOR = 102;

/**
 * Derives the Light Token ATA address.
 * Uses find_program_address([owner, LIGHT_TOKEN_PROGRAM_ID, mint], LIGHT_TOKEN_PROGRAM_ID)
 * This is NOT the same as standard SPL ATA derivation.
 */
export async function findLightTokenAta(
  owner: Address,
  mint: Address,
): Promise<Address> {
  const encoder = getAddressEncoder();
  const [pda] = await getProgramDerivedAddress({
    programAddress: LIGHT_TOKEN_PROGRAM_ADDRESS,
    seeds: [
      encoder.encode(owner),
      encoder.encode(LIGHT_TOKEN_PROGRAM_ADDRESS),
      encoder.encode(mint),
    ],
  });
  return pda;
}

export function isLightTokenInstruction(instruction: Instruction): boolean {
  return instruction.programAddress === LIGHT_TOKEN_PROGRAM_ADDRESS;
}

export function isLightTokenAtaCreation(instruction: Instruction): boolean {
  if (!isLightTokenInstruction(instruction)) return false;
  if (!instruction.data || instruction.data.length < 1) return false;
  return instruction.data[0] === CREATE_ATA_IDEMPOTENT_DISCRIMINATOR;
}

interface LightTokenTransferParsed {
  amount: bigint;
  source: Address;
  destination: Address;
  authority: Address;
  mint?: Address;
}

/**
 * Parses a Light Token transfer or transfer_checked instruction.
 *
 * Transfer (disc 3): data = [3, amount(u64_le)] — 9 bytes
 *   accounts = [source, destination, authority, system_program, fee_payer?]
 *
 * TransferChecked (disc 12): data = [12, amount(u64_le), decimals(u8)] — 10 bytes
 *   accounts = [source, mint, destination, authority, system_program, fee_payer?]
 */
export function parseLightTokenTransfer(
  instruction: Instruction,
): LightTokenTransferParsed | null {
  if (!isLightTokenInstruction(instruction)) return null;
  if (!instruction.data || !instruction.accounts) return null;

  const data = new Uint8Array(instruction.data);
  if (data.length < 9) return null;

  const discriminator = data[0];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const amount = view.getBigUint64(1, true);

  if (discriminator === TRANSFER_DISCRIMINATOR) {
    if (instruction.accounts.length < 4) return null;
    return {
      amount,
      source: instruction.accounts[0]!.address,
      destination: instruction.accounts[1]!.address,
      authority: instruction.accounts[2]!.address,
    };
  }

  if (discriminator === TRANSFER_CHECKED_DISCRIMINATOR) {
    if (data.length < 10) return null;
    if (instruction.accounts.length < 5) return null;
    return {
      amount,
      source: instruction.accounts[0]!.address,
      mint: instruction.accounts[1]!.address,
      destination: instruction.accounts[2]!.address,
      authority: instruction.accounts[3]!.address,
    };
  }

  return null;
}

/**
 * Verifies a Light Token transfer instruction against payment requirements.
 * Returns the payer address if valid, false otherwise.
 */
export async function verifyLightTokenTransfer(
  instruction: Instruction,
  expectedAmount: bigint,
  expectedMint: Address,
  expectedDestination: Address,
  facilitatorAddress: Address,
): Promise<string | false> {
  const parsed = parseLightTokenTransfer(instruction);
  if (!parsed) {
    logger.error("Failed to parse Light Token transfer instruction");
    return false;
  }

  if (parsed.authority === facilitatorAddress) {
    logger.error(
      "Dropping Light Token transfer where the transfer authority is the facilitator",
    );
    return false;
  }

  const facilitatorATA = await findLightTokenAta(
    facilitatorAddress,
    expectedMint,
  );
  if (parsed.source === facilitatorATA) {
    logger.error(
      "Dropping Light Token transfer where the source is the facilitator",
    );
    return false;
  }

  if (parsed.mint !== undefined && parsed.mint !== expectedMint) {
    logger.error("Light Token transfer mint mismatch");
    return false;
  }

  if (
    parsed.amount === expectedAmount &&
    parsed.destination === expectedDestination
  ) {
    return parsed.authority;
  }
  return false;
}
