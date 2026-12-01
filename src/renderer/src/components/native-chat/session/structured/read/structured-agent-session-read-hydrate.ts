import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentProviderSessionMetadata } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  AGENT_SESSION_INITIAL_HISTORY_LIMIT,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  NATIVE_CHAT_INITIAL_LIMIT,
  type NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
import { OLDER_PAGE_ANCHOR_ATTEMPTS } from './structured-agent-session-older-page-read'

function countsTowardInitialHistory(item: AgentJournalRenderItem): boolean {
  return item.body.kind !== 'status' || !item.body.providerFrame
}

export function createStructuredAgentSessionReadHydrate({
  target,
  sessionId,
  getState,
  apply,
  setProviderSession,
  wantsFullInitialHistory,
  onBoundedHydrate
}: {
  target: RuntimeClientTarget | null
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  setProviderSession: (providerSession: AgentProviderSessionMetadata | undefined) => void
  wantsFullInitialHistory?: () => boolean
  onBoundedHydrate?: () => void
}) {
  return async (shouldStop: () => boolean): Promise<void> => {
    if (!target) {
      return
    }
    const fullInitial = wantsFullInitialHistory?.() === true
    const result = await callStructuredAgentSession<AgentSessionHistoryResult>(
      target,
      'agentSession.history',
      {
        sessionId,
        direction: 'tail',
        limit: fullInitial ? AGENT_SESSION_HISTORY_MAX_LIMIT : AGENT_SESSION_INITIAL_HISTORY_LIMIT
      }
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
    if (!fullInitial && wantsFullInitialHistory?.() !== true && hostReportsWholeJournalState) {
      // Load at most one extra page only when the tail held only provider-frame status rows; older turns page on scroll.
      const restored = getState().items.filter(countsTowardInitialHistory).length
      if (restored === 0 && getState().hasOlder) {
        const oldest = oldestStructuredAgentSessionCursor(getState())
        if (!oldest || shouldStop()) {
          return
        }
        const older = await callStructuredAgentSession<AgentSessionHistoryResult>(
          target,
          'agentSession.history',
          {
            sessionId,
            direction: 'before',
            cursor: oldest,
            limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
          }
        )
        if (
          shouldStop() ||
          !older.ok ||
          older.page.window.oldest?.sequence === oldest.sequence ||
          oldestStructuredAgentSessionCursor(getState())?.sequence !== oldest.sequence
        ) {
          return
        }
        apply({ type: 'older-page', requestedCursor: oldest, page: older.page })
      }
      if (wantsFullInitialHistory?.() !== true) {
        if (getState().hasOlder) {
          onBoundedHydrate?.()
        }
        return
      }
    }
    // Full-history readers (bot groups) or older hosts lacking whole-journal state keep the 300-row initial window.
    let restored = getState().items.filter(countsTowardInitialHistory).length
    let anchorSlides = 0
    while (getState().hasOlder && restored < NATIVE_CHAT_INITIAL_LIMIT) {
      const oldest = oldestStructuredAgentSessionCursor(getState())
      if (!oldest || shouldStop()) {
        break
      }
      const missing = NATIVE_CHAT_INITIAL_LIMIT - restored
      const older = await callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        {
          sessionId,
          direction: 'before',
          cursor: oldest,
          limit: Math.min(AGENT_SESSION_HISTORY_MAX_LIMIT, missing)
        }
      )
      if (shouldStop()) {
        return
      }
      if (!older.ok || older.page.window.oldest?.sequence === oldest.sequence) {
        break
      }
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

export function createStructuredAgentSessionReadHydration({
  target,
  sessionId,
  getState,
  apply,
  setProviderSession,
  wantsFullInitialHistory,
  loadOlder
}: {
  target: RuntimeClientTarget | null
  sessionId: string
  getState: () => StructuredAgentSessionState
  apply: (action: StructuredAgentSessionAction) => void
  setProviderSession: (providerSession: AgentProviderSessionMetadata | undefined) => void
  wantsFullInitialHistory: () => boolean
  loadOlder: () => Promise<NativeChatOlderPageResult>
}): {
  hydrate: (shouldStop: () => boolean) => Promise<void>
  observeAction: (action: StructuredAgentSessionAction) => void
  maybeExpand: (stopped: () => boolean) => void
  clear: () => void
} {
  let hydratedBounded = false
  let expanding = false
  const hydrate = createStructuredAgentSessionReadHydrate({
    target,
    sessionId,
    getState,
    apply,
    setProviderSession,
    wantsFullInitialHistory,
    onBoundedHydrate: () => {
      hydratedBounded = true
    }
  })
  return {
    hydrate,
    observeAction: (action) => {
      if (
        action.type === 'event' &&
        (action.event.type === 'snapshot' || action.event.type === 'reset')
      ) {
        hydratedBounded = false
      }
    },
    maybeExpand: (stopped) => {
      if (
        expanding ||
        !hydratedBounded ||
        !wantsFullInitialHistory() ||
        getState().epoch === null
      ) {
        return
      }
      expanding = true
      void (async () => {
        try {
          while (!stopped() && wantsFullInitialHistory() && getState().hasOlder) {
            if (
              getState().items.filter(countsTowardInitialHistory).length >=
              NATIVE_CHAT_INITIAL_LIMIT
            ) {
              hydratedBounded = false
              return
            }
            const result = await loadOlder()
            if (result === 'exhausted' || result === 'unchanged') {
              hydratedBounded = false
              return
            }
            if (result !== 'applied') {
              return
            }
          }
          if (!getState().hasOlder) {
            hydratedBounded = false
          }
        } finally {
          expanding = false
        }
      })()
    },
    clear: () => {
      hydratedBounded = false
    }
  }
}
