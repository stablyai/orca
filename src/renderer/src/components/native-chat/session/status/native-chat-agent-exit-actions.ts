import type { Translate } from '@/i18n/use-translate'
import type { ChatAgentWatchdogState } from '../../../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { NativeChatAgentRestart } from './use-native-chat-agent-restart'

export type NativeChatAgentWatchdogControls = {
  state: ChatAgentWatchdogState | null
  heldCount: number
  onDiscardHeld: () => void
  onStopRetrying: () => void
  /** Present only when the old session's history file is known. */
  onRestartWithHistory?: () => void
  onClose: () => void
}

export type NativeChatAgentExitAction = {
  label: string
  onClick: () => void
  restarts: boolean
  /** Shown but not clickable: Resume when no session can be resumed. */
  disabled?: boolean
}

/** Why Resume is off, when it is: the session file is gone, or no session is known at all. */
export function nativeChatAgentResumeBlocker(
  restart: NativeChatAgentRestart,
  watchdog: NativeChatAgentWatchdogControls | undefined
): 'file_missing' | 'no_session' | null {
  if (watchdog?.state?.sessionFileMissing || watchdog?.state?.lastFailure === 'no_resume') {
    return 'file_missing'
  }
  return restart.canResume ? null : 'no_session'
}

/** Resume session, Restart with history, Start fresh, then Discard (for kept messages) and Close. Resume always
 *  leads, shown off when the session can't be resumed; Restart with history appears when the history is known. */
export function nativeChatAgentExitActionList(
  restart: NativeChatAgentRestart,
  watchdog: NativeChatAgentWatchdogControls | undefined,
  t: Translate
): NativeChatAgentExitAction[] {
  const resume: NativeChatAgentExitAction = {
    label: t('components.native-chat.agentPresence.resumeSession', 'Resume session'),
    onClick: () => restart.restart('resume'),
    restarts: true,
    ...(nativeChatAgentResumeBlocker(restart, watchdog) ? { disabled: true } : {})
  }
  const history: NativeChatAgentExitAction | null = watchdog?.onRestartWithHistory
    ? {
        label: t('components.native-chat.agentWatchdog.restartWithHistory', 'Restart with history'),
        onClick: watchdog.onRestartWithHistory,
        restarts: true
      }
    : null
  const fresh: NativeChatAgentExitAction = {
    label: t('components.native-chat.agentWatchdog.startFresh', 'Start fresh'),
    onClick: () => restart.restart('fresh'),
    restarts: true
  }
  const discard: NativeChatAgentExitAction | null = watchdog?.heldCount
    ? {
        label: t('components.native-chat.agentWatchdog.discardHeld', 'Discard waiting messages'),
        onClick: watchdog.onDiscardHeld,
        restarts: false
      }
    : null
  const close: NativeChatAgentExitAction | null = watchdog
    ? {
        label: t('components.native-chat.agentWatchdog.closeChat', 'Close chat'),
        onClick: watchdog.onClose,
        restarts: false
      }
    : null
  return [resume, history, fresh, discard, close].filter(
    (action): action is NativeChatAgentExitAction => action !== null
  )
}
