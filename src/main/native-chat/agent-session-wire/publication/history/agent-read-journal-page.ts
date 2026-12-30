import type { AgentReadEntry } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import { agentChatEntryOf } from '../../../../../shared/agent-conversations/agent-chat-entries'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryPage,
  type AgentSessionLatestTurn
} from '../../../../../shared/agent-session/agent-session-wire'
import { isAgentSessionContextClear } from '../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalCardReturnedItemIds } from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { AgentStatusState } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { readAgentJournalTurnOutcome } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { SqlAgentSessionJournal } from '../../../agent-session-journal/store/journal-sql-store'
import type { LiveTextRead } from '../../journal-ingress/structured-agent-session-event-sink'
import { InvalidArgumentError } from '../../../../runtime/rpc/rpc-argument-errors'
import { withSubscriberLiveText } from '../subscribers/agent-session-subscriber-live-text'
import { readAgentSessionHistoryFrame } from './agent-session-history-page'
import { CLIENT_HISTORY_READER } from './agent-session-item-wire-form'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  oversizedHistoryItem
} from './agent-session-history-page-bounds'
import {
  decodeAgentReadCursor,
  encodeAgentReadCursor,
  type AgentReadCursor
} from './agent-read-cursor'

export type AgentReadJournalPage = {
  entries: AgentReadEntry[]
  limited: boolean
  state?: AgentStatusState
  /** Reads the entries before these; absent when none are left in this context. */
  nextCursor?: string
}

export type AgentReadJournalRequest = {
  sessionId: string
  limit: number
  includeTools: boolean
  before?: string
}

/** One bounded root-only window, stopping at the latest `/clear` divider. With tools, sparse
 *  non-entry rows spend the window too; without them, it reads back until `limit` entries. */
export async function readAgentJournalPage(
  journal: SqlAgentSessionJournal,
  request: AgentReadJournalRequest,
  waiting: (itemId: string) => boolean,
  readLive: LiveTextRead
): Promise<AgentReadJournalPage> {
  const start = request.before === undefined ? null : await startBefore(journal, request.before)
  const read = (cursor?: AgentJournalCursor) =>
    readAgentSessionHistoryFrame(
      journal,
      {
        sessionId: request.sessionId,
        ...(cursor ? { direction: 'before', cursor } : { direction: 'tail' }),
        limit: AGENT_SESSION_HISTORY_MAX_LIMIT
      },
      { scope: 'own-agent', ...(start ? {} : { acceptedUnopened: true }) }
    )
  const first = await read(start?.from)
  if (start && (!first.result.ok || first.result.page.epoch !== start.before.epoch)) {
    throw staleCursor()
  }
  const shown = new ShownEntries(request, waiting)
  let { page } = first.result
  for (;;) {
    const items = withLiveText(journal, page, readLive)
    shown.take(start ? itemsBefore(items, start.before) : items, page)
    if (shown.ended || !page.hasOlder || (request.includeTools && shown.oldest)) {
      break
    }
    const older = await read(page.window.nextCursor)
    if (!older.result.ok) {
      break
    }
    page = older.result.page
  }
  const older = shown.ended ? shown.ended === 'full' : page.hasOlder
  const { latestTurn, items } = first.result.page
  const state = start
    ? undefined
    : journalTurnState(
        latestTurn,
        first.acceptedUnopened === true,
        shown,
        items.some(
          (item) =>
            (item.body.kind === 'approval' || item.body.kind === 'question') &&
            item.body.resolution.state === 'pending'
        )
      )
  return {
    entries: shown.newestFirst.toReversed(),
    limited: older || shown.shortened,
    ...(state ? { state } : {}),
    ...(older && shown.oldest
      ? {
          nextCursor: encodeAgentReadCursor({
            epoch: first.result.page.epoch,
            sequence: shown.oldest.sequence,
            itemId: shown.oldest.itemId
          })
        }
      : {})
  }
}

/** Where a `--before` read starts. The `/clear` floor also refuses an altered cursor. */
async function startBefore(
  journal: SqlAgentSessionJournal,
  encoded: string
): Promise<{ before: AgentReadCursor; from?: AgentJournalCursor }> {
  const before = decodeAgentReadCursor(encoded)
  const [head, floor] = await Promise.all([journal.reads.cursor(), journal.reads.contextFloor()])
  if (
    !before ||
    before.epoch !== head.epoch ||
    before.sequence > head.sequence ||
    before.sequence <= (floor?.sequence ?? 0)
  ) {
    throw staleCursor()
  }
  // One sequence can hold several items, so read its whole group; a cursor can't pass the head.
  return before.sequence === head.sequence
    ? { before }
    : { before, from: { epoch: before.epoch, sequence: before.sequence + 1 } }
}

const staleCursor = () =>
  new InvalidArgumentError(
    "--before must be a nextCursor from this chat's current conversation. Read again without --before for a new one."
  )

function itemsBefore(
  items: readonly AgentJournalRenderItem[],
  before: AgentReadCursor
): readonly AgentJournalRenderItem[] {
  const at = items.findIndex(
    (item) => item.sequence === before.sequence && item.itemId === before.itemId
  )
  return at !== -1 ? items.slice(0, at) : items.filter((item) => item.sequence < before.sequence)
}

/** Keep the snapshot's placements; only its own epoch can supply newer in-memory text.
 *  ShownEntries bounds the entries it shows, so live growth skips the subscriber page's room. */
function withLiveText(
  journal: SqlAgentSessionJournal,
  page: AgentSessionHistoryPage,
  readLive: LiveTextRead
): readonly AgentJournalRenderItem[] {
  const cursor = page.liveCursor ?? page.window.nextCursor
  return cursor.epoch === journal.cursor().epoch
    ? withSubscriberLiveText(
        page.items,
        (itemIds) => readLive({ appends: true, shown: true, takes: (id) => itemIds().has(id) }),
        CLIENT_HISTORY_READER.form,
        undefined,
        null
      )
    : page.items
}

/** Entries gathered newest first, across as many history pages as the read needs. */
class ShownEntries {
  readonly newestFirst: AgentReadEntry[] = []
  /** The newest entry's item, even a tool call this read leaves out. */
  newest?: AgentJournalRenderItem
  /** The oldest item read, where the next read resumes. */
  oldest?: AgentJournalRenderItem
  shortened = false
  ended?: 'full' | 'clear'
  private readonly budget: PageBudget

  constructor(
    private readonly request: AgentReadJournalRequest,
    private readonly waiting: (itemId: string) => boolean
  ) {
    this.budget = new PageBudget(request.limit)
  }

  take(items: readonly AgentJournalRenderItem[], page: AgentSessionHistoryPage): void {
    const returned = agentJournalCardReturnedItemIds(page.submissions)
    for (const item of items.toReversed()) {
      const entry = returned.has(item.itemId) ? null : entryOf(item, this.waiting)
      if (entry) {
        this.newest ??= item
        if (this.request.includeTools || item.body.kind !== 'tool-call') {
          if (!this.budget.admit(entry)) {
            this.ended = 'full'
            return
          }
          this.newestFirst.push(entry)
          this.shortened ||= entry.shortened === true
        }
      }
      this.oldest = item
      if (!returned.has(item.itemId) && isAgentSessionContextClear(item.body)) {
        this.ended = 'clear'
        return
      }
    }
  }
}

/** The latest turn as this snapshot records it. `done` only for an explicitly successful turn
 *  whose own reply is the newest entry shown, so a newer prompt never inherits it; unknown
 *  otherwise (failed, interrupted, legacy, or its reply outside this page). */
function journalTurnState(
  latest: AgentSessionLatestTurn | null | undefined,
  acceptedUnopened: boolean,
  shown: ShownEntries,
  unresolvedPrompt: boolean
): AgentStatusState | undefined {
  if (unresolvedPrompt) {
    return undefined
  }
  if (acceptedUnopened || latest?.turn.state === 'running') {
    return 'working'
  }
  const reply = shown.newestFirst[0]
  const scope = shown.newest?.turnScope
  return latest?.turn.state === 'completed' &&
    readAgentJournalTurnOutcome(latest.turn) === 'success' &&
    reply?.kind === 'message' &&
    reply.role === 'assistant' &&
    shown.newest?.body.kind === 'message' &&
    scope?.kind === 'turn' &&
    scope.turnItemId === latest.itemId
    ? 'done'
    : undefined
}

/** The entry a history item reads as. One no page could carry reads as the history's own
 *  too-large marker, said by Orca rather than the agent. */
function entryOf(
  item: AgentJournalRenderItem,
  waiting: (itemId: string) => boolean
): AgentReadEntry | null {
  const entry: AgentReadEntry | null =
    item.body.kind === 'status' && item.body.presentation === 'history-item-too-large'
      ? {
          id: item.itemId,
          timestamp: item.observedAt,
          kind: 'message',
          role: 'system',
          text: String(item.body.text),
          shortened: true
        }
      : agentChatEntryOf(item, waiting)
  if (!entry) {
    return null
  }
  const shown: AgentReadEntry = item.shortened ? { ...entry, shortened: true } : entry
  if (entryBytes(shown) <= HISTORY_PAGE_CONTENT_BUDGET_BYTES) {
    return shown
  }
  const { itemId, body: marker } = oversizedHistoryItem(item)
  return {
    id: itemId,
    timestamp: item.observedAt,
    kind: 'message',
    role: 'system',
    text: marker.kind === 'status' ? String(marker.text) : '',
    shortened: true
  }
}

/** An entry's serialized size, with its separator in the page's entries array. */
const entryBytes = (entry: AgentReadEntry) => Buffer.byteLength(JSON.stringify(entry)) + 1

/** `limit` entries within the history page's byte budget. */
class PageBudget {
  private count = 0
  private bytes = 0

  constructor(private readonly limit: number) {}

  admit(entry: AgentReadEntry): boolean {
    const size = entryBytes(entry)
    if (this.count >= this.limit || this.bytes + size > HISTORY_PAGE_CONTENT_BUDGET_BYTES) {
      return false
    }
    this.count++
    this.bytes += size
    return true
  }
}
