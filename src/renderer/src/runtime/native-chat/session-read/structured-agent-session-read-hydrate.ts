import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT,
  type AgentSessionHistoryRequest
} from '#shared/agent-session/agent-session-wire'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { NATIVE_CHAT_INITIAL_LIMIT } from './native-chat-pagination'
import { OLDER_PAGE_ANCHOR_ATTEMPTS } from './structured-agent-session-older-page-read'
import {
  NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES,
  nativeChatUsageLimitCutNeedsOlderRows
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

export function countsTowardInitialHistory(item: AgentJournalRenderItem): boolean {
  return item.body.kind !== 'status' || !item.body.providerFrame
}

/** What a chat asks for first; a launch confirmation asks the same, so its answer opens the chat. */
export function structuredAgentSessionFirstPageRequest(
  sessionId: string
): AgentSessionHistoryRequest {
  return { sessionId, direction: 'tail', limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT }
}

export function createStructuredAgentSessionReadHydrate({
  target,
  sessionId,
  getState,
  apply,
  setProviderSession
}: {
  target: RuntimeClientTarget | null
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  setProviderSession: (providerSession: AgentProviderSessionMetadata | undefined) => void
}) {
  return async (shouldStop: () => boolean): Promise<void> => {
    if (!target) {
      return
    }
    const result = await callStructuredAgentSession(
      target,
      'agentSession.history',
      structuredAgentSessionFirstPageRequest(sessionId)
    )
    if (shouldStop()) {
      return
    }
    setProviderSession(result.providerSession)
    if (!result.ok) {
      if (shouldStop()) {
        return
      }
      apply({
        type: 'event',
        event: {
          type: 'reset',
          sessionId,
          reset: result.reset,
          page: result.page,
          fence: result.fence ?? 0
        }
      })
      return
    }
    if (shouldStop()) {
      return
    }
    apply({ type: 'history-page', page: result.page })
    if (shouldStop()) {
      return
    }
    const hostReportsWholeJournalState =
      result.page.latestTurn !== undefined || result.page.working !== undefined
    if (hostReportsWholeJournalState) {
      // Older turns page on demand, except to reach a turn the tail cannot show: past a tail of only
      // provider-frame status rows (one page), or past a no-work wake turn to the turn its limit ended.
      const readOlderPage = async (limit: number): Promise<boolean> => {
        const oldest = oldestStructuredAgentSessionCursor(getState())
        if (!oldest || shouldStop()) {
          return false
        }
        const older = await callStructuredAgentSession(target, 'agentSession.history', {
          sessionId,
          direction: 'before',
          cursor: oldest,
          limit
        })
        if (
          shouldStop() ||
          !older.ok ||
          older.page.window.oldest?.sequence === oldest.sequence ||
          oldestStructuredAgentSessionCursor(getState())?.sequence !== oldest.sequence
        ) {
          return false
        }
        apply({ type: 'older-page', requestedCursor: oldest, page: older.page })
        // An empty page moves nothing, so another read would ask for it again.
        return oldestStructuredAgentSessionCursor(getState())?.sequence !== oldest.sequence
      }
      const restored = getState().items.filter(countsTowardInitialHistory).length
      if (
        restored === 0 &&
        getState().hasOlder &&
        !(await readOlderPage(AGENT_SESSION_INITIAL_HISTORY_LIMIT))
      ) {
        return
      }
      for (
        let pages = 0;
        pages < NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES &&
        getState().hasOlder &&
        nativeChatUsageLimitCutNeedsOlderRows(
          getState().items,
          getState().submissions,
          getState().latestTurn
        );
        pages += 1
      ) {
        if (!(await readOlderPage(AGENT_SESSION_HISTORY_MAX_LIMIT))) {
          return
        }
      }
      return
    }
    // Older hosts omit whole-journal turn/working fields; preserve the 300-row fallback so Stop/Working stay accurate.
    let restored = getState().items.filter(countsTowardInitialHistory).length
    let anchorSlides = 0
    while (getState().hasOlder && restored < NATIVE_CHAT_INITIAL_LIMIT) {
      const oldest = oldestStructuredAgentSessionCursor(getState())
      if (!oldest || shouldStop()) {
        break
      }
      const missing = NATIVE_CHAT_INITIAL_LIMIT - restored
      const older = await callStructuredAgentSession(target, 'agentSession.history', {
        sessionId,
        direction: 'before',
        cursor: oldest,
        limit: Math.min(AGENT_SESSION_HISTORY_MAX_LIMIT, missing)
      })
      if (shouldStop()) {
        return
      }
      if (!older.ok || older.page.window.oldest?.sequence === oldest.sequence) {
        break
      }
      // Bound re-anchoring when head trimming makes older pages discontiguous.
      if (oldestStructuredAgentSessionCursor(getState())?.sequence !== oldest.sequence) {
        anchorSlides += 1
        if (anchorSlides >= OLDER_PAGE_ANCHOR_ATTEMPTS) {
          break
        }
        continue
      }
      apply({ type: 'older-page', requestedCursor: oldest, page: older.page })
      if (shouldStop()) {
        return
      }
      restored = getState().items.filter(countsTowardInitialHistory).length
    }
  }
}
