import { setImmediate } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CODEX_RESTORE_MAX_OPERATIONS } from '../journal/codex-structured-journal-translation-restore'
import {
  readCodexJournalRecord,
  readCodexJournalString
} from '../journal/codex-structured-journal-translation-values'
import type { CodexHistoryJournalView } from '../../history/journal-views/codex-history-journal-view'
import { terminalHistoryStatus } from '../../history/journal-views/codex-history-source-facts'

function turnId(turn: Record<string, unknown>): string {
  const id = readCodexJournalString(turn, 'id')
  if (!id) {
    throw new Error('invalid-turn')
  }
  return id
}

const PAGE_SIZE = 100
const LIST_TURNS = 'thread/turns/list'

type MissingPage = {
  limit: number
  cursor: string | null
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
  onSummary?: (turn: Record<string, unknown>, first: boolean) => void
  onSavedTurn?: (turnId: string) => void
}

async function readPage(
  input: CodexHistoryRead,
  cursor: string | null,
  itemsView: 'summary' | 'full',
  limit: number
) {
  input.check()
  const page = readCodexJournalRecord(
    await waitForPromiseWithSignal(
      input.connection.request(
        LIST_TURNS,
        { threadId: input.threadId, cursor, sortDirection: 'desc', limit, itemsView },
        { timeoutMs: Math.max(1, input.deadline - Date.now()) }
      ),
      input.signal
    ).catch((error: unknown) => {
      input.check()
      throw error
    })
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
    limit,
    turns,
    ids,
    next: typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : null
  }
}

function smallerLimit(error: unknown, limit: number): number {
  if (
    !(error instanceof CodexAppServerFrameSizeError) ||
    error.method !== LIST_TURNS ||
    limit <= 1
  ) {
    throw error
  }
  return Math.floor(limit / 2)
}

async function readForwardPage(
  input: CodexHistoryRead,
  cursor: string | null,
  itemsView: 'summary' | 'full',
  limit: number
) {
  for (;;) {
    try {
      return await readPage(input, cursor, itemsView, limit)
    } catch (error) {
      limit = smallerLimit(error, limit)
    }
  }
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
    return anchor.unfinishedImports?.has(turnId(turn))
      ? terminalHistoryStatus(turn.status)
      : turn.startedAt * 1000 > anchor.importedAt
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
  let limit = PAGE_SIZE
  let count = 0
  let knownNewer = false
  do {
    if (cursors.has(cursor)) {
      throw new Error('invalid-cursor')
    }
    cursors.add(cursor)
    const page = await readForwardPage(input, cursor, 'summary', limit)
    limit = page.limit
    const saved: string[] = []
    const selected = new Set<string>()
    let hitCovered = false
    for (const turn of page.turns) {
      const id = turnId(turn)
      input.onSummary?.(turn, !seen.size)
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
      if (!selectCodexHistoryTurn(turn, anchor)) {
        continue
      }
      if (
        anchor.known.has(id) &&
        settled &&
        !missingAnswer &&
        !anchor.openTools?.has(id) &&
        !anchor.unfinishedImports?.has(id)
      ) {
        if (anchor.spawns?.has(id)) {
          saved.push(id)
        }
        continue
      }
      selected.add(id)
      // Even empty turns consume a lifecycle row in the restore budget.
      if (++count > CODEX_RESTORE_MAX_OPERATIONS) {
        throw new Error('too-large')
      }
    }
    if (selected.size || saved.length) {
      const ids = selected.size ? page.ids : saved
      pages.push({ cursor, limit, ids, selected, next: page.next })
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
  const pending = [...pages]
  while (pending.length) {
    const descriptor = pending.pop()!
    if (!descriptor.selected.size) {
      // Replay missing leads in turn order without fetching an already settled page.
      for (const id of descriptor.ids.toReversed()) {
        input.onSavedTurn?.(id)
      }
      continue
    }
    let page
    try {
      page = await readPage(input, descriptor.cursor, 'full', descriptor.limit)
    } catch (error) {
      // Only the server can give us a cursor for the older half. Restore it first as usual.
      const split = smallerLimit(error, descriptor.ids.length)
      const newer = await readPage(input, descriptor.cursor, 'summary', split)
      if (
        !newer.next ||
        newer.next === descriptor.cursor ||
        newer.next === descriptor.next ||
        JSON.stringify(newer.ids) !== JSON.stringify(descriptor.ids.slice(0, split))
      ) {
        throw new Error('changed-page')
      }
      const older = descriptor.ids.slice(split)
      pending.push(
        { ...descriptor, limit: split, ids: newer.ids, next: newer.next },
        { ...descriptor, limit: older.length, ids: older, cursor: newer.next }
      )
      continue
    }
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
  let limit = PAGE_SIZE
  let count = 0
  do {
    if (cursors.has(cursor)) {
      throw new Error('invalid-cursor')
    }
    cursors.add(cursor)
    const page = await readForwardPage(input, cursor, 'full', limit)
    limit = page.limit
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
