// The package as it crosses the pairing: read in pieces on the old computer, and appended to a hidden
// part file on the new one, which is named once whole. A carry that stops goes on where it stopped.
import { mkdir, open, rename, rm, stat, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_MOVE_CHUNK_BYTES } from '#shared/bots/moving/bot-move-params'
import { botMoveFolder } from './bot-move-folders'
import { BotMoveRefusal } from './bot-move-refusal'

const PART_FILE = '.receiving.part'
const PACKAGE_FILE = 'package.orcamove'

export function botMoveInboxPackage(moveId: string): string {
  return join(botMoveFolder(moveId), 'inbox', PACKAGE_FILE)
}

function partFile(moveId: string): string {
  return join(botMoveFolder(moveId), 'inbox', PART_FILE)
}

async function sizeOf(path: string): Promise<number | null> {
  return stat(path).then(
    (info) => info.size,
    () => null
  )
}

export async function readBotMovePiece(path: string, offset: number): Promise<Buffer> {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(BOT_MOVE_CHUNK_BYTES)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

/** How much of the package is here: all of it once named, else the part file's bytes. */
export async function botMoveReceivedBytes(moveId: string, total: number): Promise<number> {
  return (await sizeOf(botMoveInboxPackage(moveId))) !== null
    ? total
    : ((await sizeOf(partFile(moveId))) ?? 0)
}

/** Appends a piece when it starts where the part file ends; any other offset writes nothing. Answers
 *  what is here, so the sender goes on from there. */
export async function writeBotMovePiece(
  moveId: string,
  piece: { offset: number; bytes: Buffer; total: number }
): Promise<number> {
  const held = await botMoveReceivedBytes(moveId, piece.total)
  if (held >= piece.total || piece.offset !== held) {
    return held
  }
  if (held + piece.bytes.length > piece.total) {
    throw new BotMoveRefusal('A piece of the package runs past its size.')
  }
  await mkdir(join(botMoveFolder(moveId), 'inbox'), { recursive: true, mode: 0o700 })
  const part = partFile(moveId)
  const file = await open(part, 'a', 0o600)
  try {
    await file.writeFile(piece.bytes)
    await file.sync()
  } catch (error) {
    // A short write is cut back, so the next piece starts where this one did.
    await file.close()
    await truncate(part, held).catch(() => undefined)
    throw error
  }
  await file.close()
  const now = held + piece.bytes.length
  if (now === piece.total) {
    await rename(part, botMoveInboxPackage(moveId))
  }
  return now
}

export async function clearBotMoveInbox(moveId: string): Promise<void> {
  await rm(join(botMoveFolder(moveId), 'inbox'), { recursive: true, force: true })
}
