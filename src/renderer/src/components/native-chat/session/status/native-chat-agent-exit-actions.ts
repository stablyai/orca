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

export type NativeChatAgentExitAction = { label: string; onClick: () => void; restarts: boolean }

/** Resume, Restart with history, Start fresh, Close (and Discard for kept messages), primary first: Resume when the
 *  session can be resumed, else Restart with history when its history is known, else Start fresh. */
export function nativeChatAgentExitActionList(
  restart: NativeChatAgentRestart,
  watchdog: NativeChatAgentWatchdogControls | undefined,
  t: Translate
): NativeChatAgentExitAction[] {
  const cannotResume = !restart.canResume || watchdog?.state?.lastFailure === 'no_resume'
  const resume: NativeChatAgentExitAction = {
    label: t('components.native-chat.agentPresence.resumeSession', 'Resume session'),
    onClick: () => restart.restart('resume'),
    restarts: true
  }
  const history: NativeChatAgentExitAction | null =
    watchdog?.onRestartWithHistory && cannotResume
      ? {
          label: t(
            'components.native-chat.agentWatchdog.restartWithHistory',
            'Restart with history'
          ),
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
  const ordered = cannotResume ? [history, fresh] : [resume, history, fresh]
  return [...ordered, discard, close].filter(
    (action): action is NativeChatAgentExitAction => action !== null
  )
}
