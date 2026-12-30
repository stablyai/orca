// A move's records on each computer: replaced whole or not at all, so a crash keeps the last one.
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type * as z from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { botMoveFolder } from './bot-move-folders'

/** Null only when there is none: one that can't be read fails, so it never passes for no move. */
export async function readBotMoveRecord<T>(
  moveId: string,
  name: string,
  schema: z.ZodType<T>
): Promise<T | null> {
  const text = await readFile(join(botMoveFolder(moveId), name), 'utf8').catch((error: unknown) => {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  })
  return text === null ? null : schema.parse(JSON.parse(text))
}

export async function writeBotMoveRecord(
  moveId: string,
  name: string,
  value: unknown
): Promise<void> {
  const folder = botMoveFolder(moveId)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, name)
  await writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(value), 0o600)
}
