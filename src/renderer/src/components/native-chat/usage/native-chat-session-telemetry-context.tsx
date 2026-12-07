import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import type {
  AgentSessionContextUsage,
  AgentSessionJournalSpend
} from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../../../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { StructuredAgentContextUsage } from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import {
  resolveNativeChatSessionRunState,
  sharedSessionCumulativeUsageStore,
  type NativeChatSessionCumulativeUsage,
  type NativeChatSessionRunState
} from '../../../../../shared/native-chat/native-chat-session-telemetry'
import {
  sharedSessionTpsStore,
  type NativeChatSessionTpsSnapshot
} from '../../../../../shared/native-chat/native-chat-session-tps'

const LIVE_REFRESH_DELAY_MS = 500

export type NativeChatSessionTelemetry = {
  sessionId: string
  runState: NativeChatSessionRunState
  tps: NativeChatSessionTpsSnapshot | null
  cumulativeUsage: NativeChatSessionCumulativeUsage | null
  currentContext: { usedTokens: number; windowTokens: number | null } | null
}

const NativeChatSessionTelemetryContext = createContext<NativeChatSessionTelemetry | null>(null)

export function useNativeChatSessionTelemetry(): NativeChatSessionTelemetry | null {
  return useContext(NativeChatSessionTelemetryContext)
}

export function NativeChatSessionTelemetryProvider({
  sessionId,
  journalEpoch = null,
  journalItems,
  latestTurn,
  turnId,
  liveContextUsage,
  sessionSpend = null,
  contextUsage,
  isWorking,
  stopping = false,
  awaitingInput = false,
  hasReadError = false,
  children
}: {
  sessionId: string
  journalEpoch?: string | null
  journalItems: readonly AgentJournalRenderItem[]
  latestTurn?: AgentJournalTurnLifecycle | null
  turnId?: string | null
  liveContextUsage?: AgentSessionContextUsage | null
  sessionSpend?: AgentSessionJournalSpend | null
  contextUsage?: StructuredAgentContextUsage | null
  isWorking: boolean
  stopping?: boolean
  awaitingInput?: boolean
  hasReadError?: boolean
  children: ReactNode
}): React.JSX.Element {
  const [tpsSnapshot, setTpsSnapshot] = useState<NativeChatSessionTpsSnapshot | null>(null)
  const [cumulativeState, setCumulativeState] = useState<{
    sessionId: string
    usage: NativeChatSessionCumulativeUsage | null
  }>({ sessionId, usage: null })
  const [refreshToken, setRefreshToken] = useState(0)

  useLayoutEffect(() => {
    const next = sharedSessionTpsStore.record(
      sessionId,
      {
        journalItems,
        latestTurn,
        turnId,
        liveContextUsage,
        isWorking
      },
      Date.now()
    )
    setTpsSnapshot(next)
  }, [sessionId, journalItems, latestTurn, turnId, liveContextUsage, isWorking, refreshToken])

  useLayoutEffect(() => {
    const nextUsage = sharedSessionCumulativeUsageStore.record(
      sessionId,
      {
        journalItems,
        latestTurn,
        turnId,
        liveContextUsage,
        journalSpend: sessionSpend
      },
      journalEpoch
    )
    setCumulativeState({ sessionId, usage: nextUsage })
  }, [sessionId, journalEpoch, journalItems, latestTurn, turnId, liveContextUsage, sessionSpend])

  useEffect(() => {
    if (!isWorking) {
      return
    }
    let timer: number | null = null
    const scheduleOnce = (): void => {
      if (timer !== null || document.visibilityState === 'hidden') {
        return
      }
      timer = window.setTimeout(() => {
        timer = null
        setRefreshToken((n) => n + 1)
      }, LIVE_REFRESH_DELAY_MS)
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        if (timer !== null) {
          window.clearTimeout(timer)
          timer = null
        }
      } else {
        scheduleOnce()
      }
    }
    scheduleOnce()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      if (timer !== null) {
        window.clearTimeout(timer)
      }
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [isWorking, sessionId, refreshToken])

  const runState = useMemo(
    () =>
      resolveNativeChatSessionRunState({
        isWorking,
        stopping,
        awaitingInput,
        hasReadError,
        latestTurn
      }),
    [isWorking, stopping, awaitingInput, hasReadError, latestTurn]
  )

  const currentContext = useMemo(
    () =>
      contextUsage && contextUsage.usedTokens !== null
        ? { usedTokens: contextUsage.usedTokens, windowTokens: contextUsage.windowTokens }
        : null,
    [contextUsage]
  )

  const activeTps = tpsSnapshot?.sessionId === sessionId ? tpsSnapshot : null
  const activeCumulativeUsage =
    cumulativeState.sessionId === sessionId ? cumulativeState.usage : null

  const value = useMemo<NativeChatSessionTelemetry>(
    () => ({
      sessionId,
      runState,
      tps: activeTps,
      cumulativeUsage: activeCumulativeUsage,
      currentContext
    }),
    [sessionId, runState, activeTps, activeCumulativeUsage, currentContext]
  )

  return (
    <NativeChatSessionTelemetryContext.Provider value={value}>
      {children}
    </NativeChatSessionTelemetryContext.Provider>
  )
}
