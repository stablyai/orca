import { useCallback, useMemo, useState } from 'react'
import type { MobileSessionBotScope } from './mobile-session-bot-scope'
import type { RouteBot } from '../bots/panel/use-route-bot'
import {
  canConfirmMobileBotHomeClear,
  resolveMobileBotHomeClearConfirmSessionId,
  resolveMobileBotHomeClearState,
  type MobileBotHomeClearHolds,
  type MobileBotHomeClearState
} from './native-chat/composer/commands/mobile-bot-home-clear'

const IDLE_HOLDS: MobileBotHomeClearHolds = {
  working: false,
  prompt: false,
  backgroundTasksRunning: false,
  sending: false,
  rewindInFlight: false
}

type MobileBotHomeClearController = {
  state: MobileBotHomeClearState
  confirmVisible: boolean
  requestClear: () => void
  cancelClear: () => void
  confirmClear: () => void
}

/** Coordinates Bot Home Chat /clear eligibility and accidental-tap confirmation across composer and header menu. */
export function useMobileBotHomeClear(
  scope: Pick<MobileSessionBotScope, 'connection' | 'selection' | 'nativeChat'>,
  routeBot: RouteBot | null
): MobileBotHomeClearController {
  const { client, connState } = scope.connection
  const { activeSessionTab } = scope.selection
  const { showNativeChat, nativeChatController } = scope.nativeChat
  const clearControl = nativeChatController.nativeChatClearControl
  const [confirmingSessionId, setConfirmingSessionId] = useState<string | null>(null)

  const state = useMemo(
    () =>
      resolveMobileBotHomeClearState({
        routeBot: routeBot?.bot ?? null,
        tab: activeSessionTab ?? null,
        showNativeChat,
        connected: connState === 'connected',
        hasClient: client !== null,
        ready: clearControl?.ready === true,
        supportsClear: clearControl?.supportsClear === true,
        hasConversation: clearControl?.hasConversation === true,
        inFlight: clearControl?.inFlight === true,
        clearing: clearControl?.clearing === true,
        holds: clearControl?.holds ?? IDLE_HOLDS
      }),
    [routeBot?.bot, activeSessionTab, showNativeChat, connState, client, clearControl]
  )

  const botPaused = routeBot?.bot.paused === true
  const activeSessionId =
    activeSessionTab?.type === 'agent-session' ? activeSessionTab.sessionId : null
  const nextConfirmingSessionId = resolveMobileBotHomeClearConfirmSessionId({
    confirmingSessionId,
    activeSessionId,
    state,
    botPaused
  })
  if (confirmingSessionId !== nextConfirmingSessionId) {
    setConfirmingSessionId(nextConfirmingSessionId)
  }
  const confirmVisible = nextConfirmingSessionId !== null

  const requestClear = useCallback(() => {
    if (!state.visible || state.disabled || !activeSessionId) {
      return
    }
    setConfirmingSessionId(activeSessionId)
  }, [state.visible, state.disabled, activeSessionId])

  const cancelClear = useCallback(() => {
    setConfirmingSessionId(null)
  }, [])

  const confirmClear = useCallback(() => {
    setConfirmingSessionId(null)
    if (!canConfirmMobileBotHomeClear(state, botPaused)) {
      return
    }
    void clearControl?.clear()
  }, [clearControl, state, botPaused])

  return useMemo(
    () => ({
      state,
      confirmVisible,
      requestClear,
      cancelClear,
      confirmClear
    }),
    [state, confirmVisible, requestClear, cancelClear, confirmClear]
  )
}
