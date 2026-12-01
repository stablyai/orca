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

const MAX_RETURN_TO_LIVE_CATCHUP_PAGES = 4

export const resetHistoryAction = (
  sessionId: string,
  result: Extract<AgentSessionHistoryResult, { ok: false }>
) => ({
  type: 'event' as const,
  event: {
    type: 'reset' as const,
    sessionId,
    reset: result.reset,
    page: result.page,
    fence: result.fence ?? 0
  }
})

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
  return (
    !liveCursor ||
    liveCursor.epoch !== page.epoch ||
    consumedCursor(page).sequence >= liveCursor.sequence
  )
}

function mergeForwardCatchUpPage(
  base: AgentSessionHistoryPage,
  catchUp: AgentSessionHistoryPage
): AgentSessionHistoryPage {
  // Never splice an older revision before the loaded tail window, which would move the paging anchor past a hole.
  const minSeq = base.hasOlder && base.items.length > 0 ? base.items[0]!.sequence : -Infinity
  const existingIds = minSeq > -Infinity ? new Set(base.items.map((item) => item.itemId)) : null
  const admissible = existingIds
    ? catchUp.items.filter((item) => item.sequence >= minSeq || existingIds.has(item.itemId))
    : catchUp.items
  const items = mergeItems(base.items, admissible, catchUp.removedItemIds)
  const submissions = mergeSubmissions(base.submissions, catchUp.submissions, items)
  const rosterById =
    base.subagentRoster || catchUp.subagentRoster
      ? new Map(
          [...(base.subagentRoster ?? []), ...(catchUp.subagentRoster ?? [])].map((e) => [
            e.itemId,
            e
          ])
        )
      : undefined
  const nextCursor = catchUp.window.nextCursor
  return {
    ...base,
    items,
    submissions,
    window: { ...base.window, newest: catchUp.window.newest ?? base.window.newest, nextCursor },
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
      return { status: 'stale' }
    }
    const merged = mergeForwardCatchUpPage(page, catchUp.page)
    if (consumedCursor(merged).sequence <= cursor.sequence && !isCaughtUp(merged, getState())) {
      return { status: 'stale' }
    }
    page = merged
  }
  return isCaughtUp(page, getState()) ? { status: 'ready', page } : { status: 'stale' }
}
