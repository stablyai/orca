import { mapSettledWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { readRecord } from '../codex-item-field-readers'
import { codexThreadIsActive } from '../codex-structured-thread-facts'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'

/** Metadata reads one shared server keeps in flight at once, across every caller. */
export const CODEX_SHARED_METADATA_READS = 4
const READ_TIMEOUT_MS = 5_000
/** Pages one listing reads at most; a server that keeps answering with more is unknown. */
const MAX_PAGES = 64

type Reads = Pick<CodexAppServerConnection, 'request'>
/** The daemon's marker groups (codex-app-server-relay.ts): `turn` [thread], `command` [thread, item]. */
export type CodexSharedOpenWork = Record<string, string[][]>

/** Every page of a cursor listing; throws when one fails or it never ends. */
async function readPages(
  reads: Reads,
  method: string,
  params: Record<string, unknown>
): Promise<unknown[]> {
  const items: unknown[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const reply = readRecord(
      await reads.request(
        method,
        { ...params, ...(cursor === null ? {} : { cursor }) },
        { timeoutMs: READ_TIMEOUT_MS }
      )
    )
    if (!Array.isArray(reply.data)) {
      throw new Error(`codex ${method} answered without a list`)
    }
    items.push(...reply.data)
    cursor = typeof reply.nextCursor === 'string' ? reply.nextCursor : null
    if (cursor === null) {
      return items
    }
  }
  throw new Error(`codex ${method} listed more pages than Quibo reads`)
}

/** Every thread the server has loaded; throws when the listing fails. */
export async function listCodexLoadedThreads(reads: Reads): Promise<Set<string>> {
  const ids = await readPages(reads, 'thread/loaded/list', {})
  return new Set(ids.filter((id): id is string => typeof id === 'string'))
}

/** One loaded thread's open work: its running turn, and each background terminal's command. */
async function readThreadWork(reads: Reads, threadId: string): Promise<CodexSharedOpenWork> {
  const thread = readRecord(
    readRecord(
      await reads.request(
        'thread/read',
        { threadId, includeTurns: false },
        { timeoutMs: READ_TIMEOUT_MS }
      )
    ).thread
  )
  const status = readRecord(thread.status).type
  if (typeof status !== 'string') {
    throw new Error('codex thread/read answered without a status')
  }
  if (status === 'notLoaded') {
    // Unloaded since the listing: unloading ends its turn and its terminals.
    return { turn: [], command: [] }
  }
  const terminals = await readPages(reads, 'thread/backgroundTerminals/list', { threadId })
  const commands = terminals.flatMap((terminal) => {
    const itemId = readRecord(terminal).itemId
    return typeof itemId === 'string' ? [[threadId, itemId]] : []
  })
  return { turn: codexThreadIsActive(thread) ? [[threadId]] : [], command: commands }
}

/**
 * Every running turn and background command on the server, read from Codex itself: each loaded
 * thread's status and terminals. A waiting approval is an active turn. Null (unknown, so the daemon
 * never idle-stops it) when any read fails or answers without what it should.
 */
export async function readCodexSharedOpenWork(reads: Reads): Promise<CodexSharedOpenWork | null> {
  try {
    const loaded = [...(await listCodexLoadedThreads(reads))]
    // A timeout settles it (unknown), so a hung server never waits out every read.
    let hung = false
    const read = await mapSettledWithConcurrency(loaded, CODEX_SHARED_METADATA_READS, (threadId) =>
      hung
        ? Promise.reject(new Error('codex open work is unknown already'))
        : readThreadWork(reads, threadId).catch((error: unknown) => {
            hung ||= error instanceof CodexAppServerTimeoutError
            throw error
          })
    )
    // A helper spawned during the reads came from a turn read as active, unless that turn ended
    // first; then it is loaded by now. Any thread new since the first listing makes this unknown.
    const after = await listCodexLoadedThreads(reads)
    const listed = new Set(loaded)
    if ([...after].some((threadId) => !listed.has(threadId))) {
      return null
    }
    const turn: string[][] = []
    const command: string[][] = []
    for (const [index, result] of read.entries()) {
      if (result.status !== 'fulfilled') {
        // A thread unloaded since (Codex unloads an idle one 60 s after its chat leaves) has no
        // turn or terminals left; a read that failed on one still loaded leaves it unknown.
        if (hung || after.has(loaded[index] ?? '')) {
          return null
        }
        continue
      }
      turn.push(...(result.value.turn ?? []))
      command.push(...(result.value.command ?? []))
    }
    return { turn, command }
  } catch {
    return null
  }
}
