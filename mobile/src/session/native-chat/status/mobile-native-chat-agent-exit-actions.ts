import type { Translate } from '../../../i18n/mobile-i18n'
import { chatAgentHistoryRestartPrompt } from '#shared/native-chat/agent-presence/chat-agent-history-restart-prompt'
import { chatAgentSavedHistoryRestartPrompt } from '#shared/native-chat/agent-presence/chat-agent-history-excerpt'
import type { MobileChatAgentWatchdog } from '../../../terminal/host-operations/terminal-reply-schema'
import type { MobileNativeChatAgentRestart } from './use-mobile-native-chat-agent-restart'
import type { MobileNativeChatAgentNoticeAction } from './mobile-native-chat-agent-presence-copy'

/** Why Resume is off, when it is: the session file is gone, or no session is known at all. */
export function mobileNativeChatAgentResumeBlocker(
  restart: MobileNativeChatAgentRestart,
  watchdog: MobileChatAgentWatchdog | null
): 'file_missing' | 'no_session' | null {
  if (watchdog?.sessionFileMissing || watchdog?.lastFailure === 'no_resume') {
    return 'file_missing'
  }
  return restart.canResume ? null : 'no_session'
}

/** The exit notice's buttons: Stop retrying while the host resumes the agent; otherwise Resume session (shown off
 *  when the session can't be resumed), Restart with history when its history file is known, Start fresh, then
 *  Close. */
export function mobileNativeChatAgentExitActions(args: {
  restart: MobileNativeChatAgentRestart
  watchdog: MobileChatAgentWatchdog | null
  restarting: boolean
  holdFirst: ((text: string) => () => void) | undefined
  t: Translate
}): MobileNativeChatAgentNoticeAction[] {
  const { restart, watchdog, restarting, holdFirst, t } = args
  if (watchdog?.phase === 'restarting' && !restarting) {
    return [
      {
        id: 'stop-retrying',
        label: t('chat.agentWatchdog.stopRetrying', 'Stop retrying'),
        onPress: restart.stopRetrying
      }
    ]
  }
  const blocked = mobileNativeChatAgentResumeBlocker(restart, watchdog) !== null
  const transcriptPath = watchdog?.sessionFileMissing ? undefined : watchdog?.transcriptPath
  const resume: MobileNativeChatAgentNoticeAction = {
    id: 'resume',
    label: t('chat.agentPresence.resumeSession', 'Resume session'),
    onPress: () => restart.restart('resume'),
    disabled: restarting || blocked
  }
  const history: MobileNativeChatAgentNoticeAction | null =
    holdFirst && (transcriptPath || watchdog?.savedHistory)
      ? {
          id: 'history',
          label: t('chat.agentWatchdog.restartWithHistory', 'Restart with history'),
          onPress: () => {
            if (transcriptPath) {
              restart.stopRetrying()
              restart.restart('fresh', () =>
                Promise.resolve(() => holdFirst(chatAgentHistoryRestartPrompt(transcriptPath)))
              )
              return
            }
            // The session file is gone: the new session gets Orca's own saved copy of the chat, or none starts.
            restart.restart('fresh', () =>
              restart
                .fetchSavedHistory()
                .then((saved) =>
                  saved ? () => holdFirst(chatAgentSavedHistoryRestartPrompt(saved)) : null
                )
            )
          },
          disabled: restarting
        }
      : null
  const fresh: MobileNativeChatAgentNoticeAction = {
    id: 'fresh',
    label: t('chat.agentWatchdog.startFresh', 'Start fresh'),
    onPress: () => restart.restart('fresh'),
    disabled: restarting
  }
  const close: MobileNativeChatAgentNoticeAction = {
    id: 'close',
    label: t('chat.agentWatchdog.closeChat', 'Close chat'),
    onPress: restart.close
  }
  const ordered = [resume, history, fresh].filter(
    (action): action is MobileNativeChatAgentNoticeAction => action !== null
  )
  // The first button that can act is the primary one.
  const primary = blocked ? 1 : 0
  return [
    ...ordered.map((action, index) => (index === primary ? { ...action, primary: true } : action)),
    close
  ]
}
