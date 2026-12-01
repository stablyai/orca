import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryPage,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { mergeItems } from '../../../../../../../shared/agent-session/view/structured-agent-session-history-state'
import { mergeSubmissions } from '../../../../../../../shared/agent-session/view/structured-agent-session-item-retention'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

/** Bounded so a burst cannot turn one return-to-live into an unbounded forward paging chain. */
const MAX_RETURN_TO_LIVE_CATCHUP_PAGES = 4

export type ReturnToLiveCatchUpOutcome =
  | { status: 'ready'; page: AgentSessionHistoryPage }
  | { status: 'reset'; result: Extract<AgentSessionHistoryResult, { ok: false }> }
  | { status: 'superseded' }
  | { status: 'stale' }

function consumedCursor(page: AgentSessionHistoryPage) {
  if (page.hasNewer) {
    return page.direction === 'after'
      ? page.window.nextCursor
      : (page.window.newest ?? page.window.nextCursor)
  }
  return page.liveCursor ?? page.window.newest ?? page.window.nextCursor
}

function isCaughtUp(page: AgentSessionHistoryPage, state: StructuredAgentSessionState): boolean {
  if (page.hasNewer) {
    return false
  }
  const liveCursor = state.cursor
  if (!liveCursor || liveCursor.epoch !== page.epoch) {
    return true
  }
  return consumedCursor(page).sequence >= liveCursor.sequence
}

function mergeForwardCatchUpPage(
  base: AgentSessionHistoryPage,
  catchUp: AgentSessionHistoryPage
): AgentSessionHistoryPage {
  const items = mergeItems(base.items, catchUp.items, catchUp.removedItemIds)
  const submissions = mergeSubmissions(base.submissions, catchUp.submissions, items)
  const rosterById =
    base.subagentRoster || catchUp.subagentRoster
      ? new Map(
          [...(base.subagentRoster ?? []), ...(catchUp.subagentRoster ?? [])].map((entry) => [
            entry.itemId,
            entry
          ])
        )
      : undefined
  const nextCursor = catchUp.window.nextCursor
  return {
    ...base,
    items,
    submissions,
    window: {
      ...base.window,
      newest: catchUp.window.newest ?? base.window.newest,
      nextCursor
    },
    // Never advance liveCursor past the consumed window boundary while more forward pages remain.
    liveCursor: catchUp.hasNewer ? nextCursor : (catchUp.liveCursor ?? nextCursor),
    hasNewer: catchUp.hasNewer,
    ...(rosterById ? { subagentRoster: [...rosterById.values()] } : {}),
    ...(!catchUp.hasNewer && catchUp.latestTurn !== undefined
      ? { latestTurn: catchUp.latestTurn }
      : {}),
    ...(!catchUp.hasNewer && catchUp.actionablePromptIds !== undefined
      ? { actionablePromptIds: catchUp.actionablePromptIds }
      : {}),
    ...(!catchUp.hasNewer && catchUp.working !== undefined ? { working: catchUp.working } : {}),
    ...(catchUp.hostNow !== undefined ? { hostNow: catchUp.hostNow } : {})
  }
}

/** Catches a tail or near-tail page up to the live subscription cursor before returning to live mode. */
export async function catchUpReturnToLivePage({
  target,
  sessionId,
  initialPage,
  getState,
  shouldStop
}: {
  target: RuntimeClientTarget
  sessionId: string
  initialPage: AgentSessionHistoryPage
  getState: () => StructuredAgentSessionState
  shouldStop: () => boolean
}): Promise<ReturnToLiveCatchUpOutcome> {
  let page = initialPage
  for (let attempt = 0; attempt < MAX_RETURN_TO_LIVE_CATCHUP_PAGES; attempt += 1) {
    if (shouldStop()) {
      return { status: 'superseded' }
    }
    if (isCaughtUp(page, getState())) {
      return { status: 'ready', page }
    }
    const cursor = consumedCursor(page)
    const catchUp = await callStructuredAgentSession<AgentSessionHistoryResult>(
      target,
      'agentSession.history',
      {
        sessionId,
        direction: 'after',
        cursor,
        limit: AGENT_SESSION_HISTORY_MAX_LIMIT
      }
    )
    if (shouldStop()) {
      return { status: 'superseded' }
    }
    if (!catchUp.ok) {
      return { status: 'reset', result: catchUp }
    }
    if (catchUp.page.epoch !== page.epoch) {
      return { status: 'superseded' }
    }
    const previousSequence = cursor.sequence
    page = mergeForwardCatchUpPage(page, catchUp.page)
    if (consumedCursor(page).sequence <= previousSequence && page.hasNewer) {
      break
    }
  }
  if (isCaughtUp(page, getState())) {
    return { status: 'ready', page }
  }
  // A large burst exceeded bounded forward catch-up; jump directly to a fresh tail page once.
  const freshTail = await callStructuredAgentSession<AgentSessionHistoryResult>(
    target,
    'agentSession.history',
    { sessionId, direction: 'tail', limit: AGENT_SESSION_HISTORY_MAX_LIMIT }
  )
  if (shouldStop()) {
    return { status: 'superseded' }
  }
  if (!freshTail.ok) {
    return { status: 'reset', result: freshTail }
  }
  if (freshTail.page.epoch !== page.epoch) {
    return { status: 'superseded' }
  }
  return isCaughtUp(freshTail.page, getState())
    ? { status: 'ready', page: freshTail.page }
    : { status: 'stale' }
}
