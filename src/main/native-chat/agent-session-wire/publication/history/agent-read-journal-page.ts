import type {
  AgentReadEntry,
  AgentReadRetry
} from '#shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-turn-activity-wire'
import { agentChatEntryOf } from '../../../../../shared/agent-conversations/agent-chat-entries'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionLatestTurn
} from '../../../../../shared/agent-session/agent-session-wire'
import { isAgentSessionContextClear } from '../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalCardReturnedItemIds,
  type AgentJournalCardSubmission
} from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { AgentStatusState } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { readAgentJournalTurnOutcome } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { SqlAgentSessionJournal } from '../../../agent-session-journal/store/journal-sql-store'
import type { LiveTextRead } from '../../journal-ingress/structured-agent-session-event-sink'
import { withSubscriberLiveText } from '../subscribers/agent-session-subscriber-live-text'
import { readAgentSessionHistoryFrame } from './agent-session-history-page'
import { CLIENT_HISTORY_READER } from './agent-session-item-wire-form'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  oversizedHistoryItem
} from './agent-session-history-page-bounds'

export type AgentReadJournalPage = {
  entries: AgentReadEntry[]
  limited: boolean
  state?: AgentStatusState
  retry?: AgentReadRetry
  conversationToken?: string
}

/** One bounded root-only history window, from one snapshot. Stop at its latest `/clear`
 *  divider; sparse non-entry rows spend the window too, so they cannot cause an unbounded walk. */
export async function readAgentJournalPage(
  journal: SqlAgentSessionJournal,
  request: { sessionId: string; limit: number },
  waiting: (itemId: string) => boolean,
  readLive: LiveTextRead,
  readActivity: (sessionId: string) => AgentSessionTurnActivity | null
): Promise<AgentReadJournalPage> {
  const frame = await readAgentSessionHistoryFrame(
    journal,
    {
      sessionId: request.sessionId,
      direction: 'tail',
      limit: AGENT_SESSION_HISTORY_MAX_LIMIT
    },
    { scope: 'own-agent', acceptedUnopened: true }
  )
  const { page } = frame.result
  const cursor = page.liveCursor ?? page.window.nextCursor
  // Keep the snapshot's placements; only its own epoch can supply newer in-memory text.
  // pageEntries bounds the entries it shows, so live growth skips the subscriber page's room.
  const sameEpoch = cursor.epoch === journal.cursor().epoch
  const items = sameEpoch
    ? withSubscriberLiveText(
        page.items,
        (itemIds) => readLive({ appends: true, shown: true, takes: (id) => itemIds().has(id) }),
        CLIENT_HISTORY_READER.form,
        undefined,
        null
      )
    : page.items
  const shown = pageEntries(items, page.submissions, page.hasOlder, request.limit, waiting)
  const state = journalTurnState(
    page.latestTurn,
    frame.acceptedUnopened === true,
    shown,
    page.items.some(
      (item) =>
        (item.body.kind === 'approval' || item.body.kind === 'question') &&
        item.body.resolution.state === 'pending'
    )
  )
  const result: AgentReadJournalPage = {
    entries: shown.entries,
    limited: shown.limited,
    ...(state ? { state } : {}),
    ...(frame.conversationToken ? { conversationToken: frame.conversationToken } : {})
  }
  // A retry row outlives the disconnect. Only the live line for this running turn is current.
  const turn = page.latestTurn?.turn
  if (state === 'working' && sameEpoch && !frame.acceptedUnopened && turn?.state === 'running') {
    const activity = readActivity(request.sessionId)
    if (activity?.turnId === turn.turnId && activity.retry) {
      const { kind, attempt, maxAttempts, httpStatus, reason, retryAt } = activity.retry
      result.retry = { kind, attempt, maxAttempts, httpStatus, reason, retryAt }
    }
  }
  return result
}

type ShownEntries = { entries: AgentReadEntry[]; limited: boolean; newest?: AgentJournalRenderItem }

function pageEntries(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  hasOlder: boolean,
  limit: number,
  waiting: (itemId: string) => boolean
): ShownEntries {
  const returned = agentJournalCardReturnedItemIds(submissions)
  const page = new PageBudget(limit)
  const newestFirst: AgentReadEntry[] = []
  let newest: AgentJournalRenderItem | undefined
  let omitted = false
  const shown = (limited: boolean): ShownEntries => ({
    entries: newestFirst.toReversed(),
    limited,
    ...(newest ? { newest } : {})
  })
  for (const item of items.toReversed()) {
    if (returned.has(item.itemId)) {
      continue
    }
    const entry = entryOf(item, waiting)
    if (entry) {
      if (!page.admit(entry)) {
        return shown(true)
      }
      newestFirst.push(entry)
      newest ??= item
      omitted ||= entry.shortened === true
    }
    if (isAgentSessionContextClear(item.body)) {
      return shown(omitted)
    }
  }
  return shown(omitted || hasOlder)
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
  const reply = shown.entries.at(-1)
  const scope = shown.newest?.turnScope
  return latest?.turn.state === 'completed' &&
    readAgentJournalTurnOutcome(latest.turn) === 'success' &&
    reply?.kind === 'message' &&
    reply.role === 'assistant' &&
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
      ? { kind: 'message', role: 'system', text: String(item.body.text), shortened: true }
      : agentChatEntryOf(item, waiting)
  if (!entry) {
    return null
  }
  const shown: AgentReadEntry = item.shortened ? { ...entry, shortened: true } : entry
  if (entryBytes(shown) <= HISTORY_PAGE_CONTENT_BUDGET_BYTES) {
    return shown
  }
  const marker = oversizedHistoryItem(item).body
  return {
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
