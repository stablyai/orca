import type { Translate } from '../../../i18n/mobile-i18n'
import { chatAgentHistoryRestartPrompt } from '../../../../../src/shared/native-chat/agent-presence/chat-agent-history-restart-prompt'
import type { MobileChatAgentWatchdog } from '../../../terminal/host-operations/terminal-reply-schema'
import type { MobileNativeChatAgentRestart } from './use-mobile-native-chat-agent-restart'
import type { MobileNativeChatAgentNoticeAction } from './mobile-native-chat-agent-presence-copy'

/** The exit notice's buttons, primary first: Stop retrying while the host resumes the agent; otherwise Resume when
 *  the session can be resumed, else Restart with history when its history file is known, else Start fresh; then
 *  Close. */
export function mobileNativeChatAgentExitActions(args: {
  restart: MobileNativeChatAgentRestart
  watchdog: MobileChatAgentWatchdog | null
  restarting: boolean
  holdFirst: ((text: string) => void) | undefined
  t: Translate
}): MobileNativeChatAgentNoticeAction[] {
  const { restart, watchdog, restarting, holdFirst, t } = args
  if (watchdog?.phase === 'restarting' && !restarting) {
    return [
      {
        label: t('chat.agentWatchdog.stopRetrying', 'Stop retrying'),
        onPress: restart.stopRetrying
      }
    ]
  }
  const cannotResume = !restart.canResume || watchdog?.lastFailure === 'no_resume'
  const transcriptPath = watchdog?.transcriptPath
  const resume: MobileNativeChatAgentNoticeAction = {
    label: t('chat.agentPresence.resumeSession', 'Resume session'),
    onPress: () => restart.restart('resume'),
    disabled: restarting
  }
  const history: MobileNativeChatAgentNoticeAction | null =
    cannotResume && transcriptPath && holdFirst
      ? {
          label: t('chat.agentWatchdog.restartWithHistory', 'Restart with history'),
          onPress: () => {
            holdFirst(chatAgentHistoryRestartPrompt(transcriptPath))
            restart.stopRetrying()
            restart.restart('fresh')
          },
          disabled: restarting
        }
      : null
  const fresh: MobileNativeChatAgentNoticeAction = {
    label: t('chat.agentWatchdog.startFresh', 'Start fresh'),
    onPress: () => restart.restart('fresh'),
    disabled: restarting
  }
  const close: MobileNativeChatAgentNoticeAction = {
    label: t('chat.agentWatchdog.closeChat', 'Close chat'),
    onPress: restart.close
  }
  const ordered = (cannotResume ? [history, fresh] : [resume, history, fresh]).filter(
    (action): action is MobileNativeChatAgentNoticeAction => action !== null
  )
  return [{ ...ordered[0], primary: true }, ...ordered.slice(1), close]
}
