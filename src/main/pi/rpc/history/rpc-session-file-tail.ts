import { open } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { HISTORY_CATCH_UP_MAX_IMPORT_ROWS } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { piBranchSince, piEntrySchema, type PiSessionEntry } from './rpc-history-import'

const BLOCK_BYTES = 64 * 1024
// Bound tail scanning to the peer's maximum accepted reply size.
const MAX_TAIL_BYTES = 8 * 1024 * 1024

/** File-tail ID only hints where to query; Pi's loaded-tree answer remains authoritative. */
export async function readPiSessionLastEntryId(file: string): Promise<string | null> {
  for await (const line of piSessionTailLines(file)) {
    const id = entryId(line)
    if (id !== null) {
      return id
    }
  }
  return null
}

/** Follow only a proven suffix. A divergent branch needs the full tree from Pi. */
export async function readPiSessionBranch(
  file: string,
  anchor: string,
  signal: AbortSignal,
  yieldTurn: () => Promise<void>,
  fallback?: string
) {
  const entries: PiSessionEntry[] = []
  let candidate = anchor
  let started = Date.now()
  for await (const line of piSessionTailLines(file, signal)) {
    if (!line.trim()) {
      continue
    }
    const entry = piEntrySchema.safeParse(parseJsonObject(line))
    if (!entry.success) {
      return null
    }
    const id = entry.data.id
    if (id === candidate) {
      const branch = piBranchSince({ entries, leafId: entries[0]?.id ?? id }, id)
      if (branch) {
        return { ...branch, rewound: id !== anchor }
      }
      if (!fallback || candidate === fallback) {
        return null
      }
      candidate = fallback
    }
    entries.push(entry.data)
    if (entries.length > HISTORY_CATCH_UP_MAX_IMPORT_ROWS) {
      return null
    }
    if (Date.now() - started >= 8) {
      await yieldTurn()
      started = Date.now()
      signal.throwIfAborted()
    }
  }
  return null
}

async function* piSessionTailLines(file: string, signal?: AbortSignal) {
  const handle = await open(file, 'r')
  try {
    let position = (await handle.stat()).size
    const floor = Math.max(0, position - MAX_TAIL_BYTES)
    // Reassemble the newest partial line in file order.
    let partial: Buffer[] = []
    // A last line without its newline is still being appended; it is not an entry yet.
    let complete = false
    while (position > floor) {
      signal?.throwIfAborted()
      const length = Math.min(BLOCK_BYTES, position - floor)
      position -= length
      const block = Buffer.alloc(length)
      if ((await handle.read(block, 0, length, position)).bytesRead !== length) {
        return
      }
      let end = length
      for (let index = length - 1; index >= 0; index--) {
        if (block[index] !== 0x0a) {
          continue
        }
        if (complete) {
          yield Buffer.concat([block.subarray(index + 1, end), ...partial]).toString('utf8')
        }
        complete = true
        partial = []
        end = index
      }
      partial.unshift(block.subarray(0, end))
    }
    if (position === 0 && complete) {
      yield Buffer.concat(partial).toString('utf8')
    }
  } finally {
    await handle.close()
  }
}

const entryHeadSchema = lazyZodSchema(() =>
  z.looseObject({ type: z.unknown(), id: z.string().min(1) })
)

function entryId(line: string): string | null {
  const head = entryHeadSchema.safeParse(parseJsonObject(line))
  return head.success && head.data.type !== 'session' ? head.data.id : null
}
