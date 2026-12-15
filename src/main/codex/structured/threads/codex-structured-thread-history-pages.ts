import { setImmediate } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import { CODEX_RESTORE_MAX_OPERATIONS } from '../journal/codex-structured-journal-translation-restore'
import {
  readCodexJournalRecord,
  readCodexJournalString
} from '../journal/codex-structured-journal-translation-values'
import type { CodexHistoryJournalView } from '../../history/journal-views/codex-history-journal-view'

function turnId(turn: Record<string, unknown>): string {
  const id = readCodexJournalString(turn, 'id')
  if (!id) {
    throw new Error('invalid-turn')
  }
  return id
}

const DEFAULT_HISTORY_PAGE_LIMIT = 100

type MissingPage = {
  cursor: string | null
  limit: number
  ids: string[]
  selected: Set<string>
  next: string | null
}
export type CodexHistoryRead = {
  connection: Pick<CodexAppServerConnection, 'request'>
  threadId: string
  signal: AbortSignal
  deadline: number
  check: () => void
}

async function readPage(
  input: CodexHistoryRead,
  cursor: string | null,
  itemsView: 'summary' | 'full',
  limit = DEFAULT_HISTORY_PAGE_LIMIT
) {
  input.check()
  const page = readCodexJournalRecord(
    await waitForPromiseWithSignal(
      input.connection.request(
        'thread/turns/list',
        { threadId: input.threadId, cursor, sortDirection: 'desc', limit, itemsView },
        { timeoutMs: Math.max(1, input.deadline - Date.now()) }
      ),
      input.signal
    )
  )
  input.check()
  if (
    !Array.isArray(page.data) ||
    (page.nextCursor != null && typeof page.nextCursor !== 'string')
  ) {
    throw new Error('invalid-page')
  }
  const turns = page.data.map(readCodexJournalRecord)
  const ids = turns.map(turnId)
  return {
    turns,
    ids,
    next: typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : null
  }
}

/** Halves page size when a single `thread/turns/list` response exceeds the transport frame cap. */
async function readBoundedPage(
  input: CodexHistoryRead,
  cursor: string | null,
  itemsView: 'summary' | 'full',
  initialLimit: number
) {
  let limit = Math.max(1, initialLimit)
  for (;;) {
    try {
      const page = await readPage(input, cursor, itemsView, limit)
      return { ...page, limit }
    } catch (error) {
      if (!(error instanceof CodexAppServerFrameSizeError) || limit <= 1) {
        throw error
      }
      limit = Math.max(1, Math.floor(limit / 2))
    }
  }
}

/** Reads a discovered page's full turns, splitting into smaller slices if one response is too large. */
async function readFullPage(input: CodexHistoryRead, descriptor: MissingPage) {
  try {
    return await readPage(input, descriptor.cursor, 'full', descriptor.limit)
  } catch (error) {
    if (!(error instanceof CodexAppServerFrameSizeError) || descriptor.ids.length <= 1) {
      throw error
    }
  }
  const turns: Record<string, unknown>[] = []
  const ids: string[] = []
  const cursors = new Set<string | null>()
  let cursor = descriptor.cursor
  let sliceLimit = Math.max(1, Math.floor(descriptor.ids.length / 2))
  while (turns.length < descriptor.ids.length) {
    if (cursors.has(cursor)) {
      throw new Error('invalid-cursor')
    }
    cursors.add(cursor)
    const remaining = descriptor.ids.length - turns.length
    const slice = await readBoundedPage(input, cursor, 'full', Math.min(sliceLimit, remaining))
    if (slice.turns.length === 0) {
      throw new Error('changed-page')
    }
    sliceLimit = slice.limit
    turns.push(...slice.turns)
    ids.push(...slice.ids)
    cursor = slice.next
    if (cursor === null) {
      break
    }
    await setImmediate()
  }
  return { turns, ids, next: cursor }
}

export function selectCodexHistoryTurn(
  turn: Record<string, unknown>,
  anchor: CodexHistoryJournalView
): boolean {
  if (anchor.covered?.has(turnId(turn))) {
    return false
  }
  if (anchor.unresolvedOrigin) {
    throw new Error('no-legacy-origin')
  }
  if (anchor.importedAt !== null) {
    if (typeof turn.startedAt !== 'number' || !Number.isFinite(turn.startedAt)) {
      throw new Error('undated-turn')
    }
    return turn.startedAt * 1000 > anchor.importedAt
  }
  return true
}

/** Codex's start (seconds) of each of these turns that reports one. */
export function codexTurnStarts(turns: readonly Record<string, unknown>[]): Map<string, number> {
  return new Map(
    turns.flatMap((turn) =>
      typeof turn.startedAt === 'number' ? [[turnId(turn), turn.startedAt] as const] : []
    )
  )
}

/** Known identities exclude themselves, never the older gaps behind them. */
export async function discoverCodexHistory(
  input: CodexHistoryRead,
  anchor: CodexHistoryJournalView,
  /** Helper catch-up stops once it reaches inherited parent turns (`anchor.covered`). */
  helper = false
) {
  if (anchor.unresolvedOrigin) {
    throw new Error('no-legacy-origin')
  }
  const pages: MissingPage[] = []
  const seen = new Set<string>()
  /** Codex's start (seconds) of each turn it lists. */
  const starts = new Map<string, number>()
  const cursors = new Set<string | null>()
  let cursor: string | null = null
  let pageLimit = DEFAULT_HISTORY_PAGE_LIMIT
  let count = 0
  let knownNewer = false
  do {
    if (cursors.has(cursor)) {
      throw new Error('invalid-cursor')
    }
    cursors.add(cursor)
    const page = await readBoundedPage(input, cursor, 'summary', pageLimit)
    pageLimit = page.limit
    const selected = new Set<string>()
    let hitCovered = false
    for (const turn of page.turns) {
      const id = turnId(turn)
      if (seen.has(id)) {
        throw new Error('repeated-turn')
      }
      seen.add(id)
      if (typeof turn.startedAt === 'number') {
        starts.set(id, turn.startedAt)
      }
      if (helper && anchor.covered?.has(id)) {
        hitCovered = true
        continue
      }
      const missingAnswer =
        !anchor.assistants?.has(id) &&
        Array.isArray(turn.items) &&
        turn.items.some((item) => readCodexJournalRecord(item).type === 'agentMessage')
      // By Codex's order (newest first): a known turn is settled once a newer one was known too.
      const settled = anchor.newestOpen === true ? knownNewer : anchor.terminal?.has(id)
      knownNewer ||= anchor.known.has(id)
      if (
        !selectCodexHistoryTurn(turn, anchor) ||
        (anchor.known.has(id) && settled && !missingAnswer && !anchor.openTools?.has(id))
      ) {
        continue
      }
      selected.add(id)
      // Even empty turns consume a lifecycle row in the restore budget.
      if (++count > CODEX_RESTORE_MAX_OPERATIONS) {
        throw new Error('too-large')
      }
    }
    if (selected.size) {
      pages.push({ cursor, limit: page.limit, ids: page.ids, selected, next: page.next })
    }
    if (hitCovered) {
      break
    }
    cursor = page.next
    await setImmediate()
  } while (cursor !== null)
  return {
    pages,
    order: [...seen].toReversed(),
    starts,
    rewound: anchor.latest !== null && !seen.has(anchor.latest)
  }
}

/** Same cursor semantics in both views; reject a provider that changed selection between reads.
 */
export async function* loadCodexHistory(
  input: CodexHistoryRead,
  pages: readonly MissingPage[],
  onReadTurn: (turn: Record<string, unknown>) => Promise<void>,
  /** Of each page, only the turns discovery selected are restored; the rest go here. */
  skipped?: (turn: Record<string, unknown>) => void
) {
  for (const descriptor of pages.toReversed()) {
    const page = await readFullPage(input, descriptor)
    if (
      page.next !== descriptor.next ||
      JSON.stringify(page.ids) !== JSON.stringify(descriptor.ids)
    ) {
      throw new Error('changed-page')
    }
    for (const turn of page.turns.toReversed()) {
      input.check()
      if (turn.itemsView !== 'full' || !Array.isArray(turn.items)) {
        throw new Error('summary-turn')
      }
    }
    for (const turn of page.turns.toReversed()) {
      input.check()
      await onReadTurn(turn)
    }
    for (const turn of page.turns.toReversed()) {
      if (!skipped || descriptor.selected.has(turnId(turn))) {
        yield turn
      } else {
        skipped(turn)
      }
    }
  }
}

/** Recent exact-proof reads have their own open budget, independent of transcript import. */
export async function* loadCodexReceiptHistory(input: CodexHistoryRead) {
  const cursors = new Set<string | null>()
  let cursor: string | null = null
  let pageLimit = DEFAULT_HISTORY_PAGE_LIMIT
  let count = 0
  do {
    if (cursors.has(cursor)) {
      throw new Error('invalid-cursor')
    }
    cursors.add(cursor)
    const page = await readBoundedPage(input, cursor, 'full', pageLimit)
    pageLimit = page.limit
    for (const turn of page.turns) {
      input.check()
      if (++count > CODEX_RESTORE_MAX_OPERATIONS) {
        return
      }
      if (Array.isArray(turn.items)) {
        yield turn
      }
    }
    cursor = page.next
    await setImmediate()
  } while (cursor !== null)
}
