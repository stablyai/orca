import { open } from 'node:fs/promises'
import { sessionIdFromFileName } from '../../../ai-vault/parsing/session-scanner-accumulator'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { samePiDirectory } from '../launch/pi-session-header'
import { piEntriesAnswerSchema } from './rpc-history-import'

export const PI_AT_REST_MAX_BYTES = 8 * 1024 * 1024
const MAX_RECORDS = 2_000

/** A Pi file stores append order, including abandoned branches. Only its last entry names the leaf. */
export async function readPiTree(
  file: string,
  size: number,
  cwd: string,
  check: () => void,
  yieldTurn: () => Promise<void>
) {
  const handle = await open(file, 'r')
  const buffer = Buffer.alloc(size)
  try {
    check()
    const { bytesRead } = await handle.read(buffer, 0, size, 0)
    if (bytesRead !== size || buffer.at(-1) !== 10) {
      return null
    }
  } finally {
    await handle.close()
  }
  check()
  const lines = buffer.toString('utf8').split('\n', MAX_RECORDS + 2)
  if (lines.length > MAX_RECORDS + 1) {
    return null
  }
  // Target Pi v3-style trees with stable entry IDs and a matching filename session ID.
  // Leave legacy index-based migrations to Pi itself.
  const header = parseJsonObject(lines[0] ?? '')
  if (
    header?.type !== 'session' ||
    header.id !== sessionIdFromFileName(file) ||
    typeof header.cwd !== 'string' ||
    !(await samePiDirectory(header.cwd, cwd))
  ) {
    return null
  }
  const entries: Record<string, unknown>[] = []
  const ids = new Set<string>()
  let leafId: string | null = null
  for (const [index, line] of lines.slice(1, -1).entries()) {
    if (index % 128 === 0) {
      await yieldTurn()
    }
    check()
    const row = parseJsonObject(line)
    if (
      !row ||
      row.type === 'session' ||
      typeof row.id !== 'string' ||
      ids.has(row.id) ||
      (row.parentId !== null && (typeof row.parentId !== 'string' || !ids.has(row.parentId)))
    ) {
      return null
    }
    ids.add(row.id)
    leafId = row.id
    entries.push(row)
  }
  return piEntriesAnswerSchema.safeParse({ entries, leafId }).data ?? null
}
