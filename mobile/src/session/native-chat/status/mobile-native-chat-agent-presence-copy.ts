import { useMemo } from 'react'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileNativeChatController } from '../mobile-native-chat-controller-contract'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  isNativeChatRestartNewConversation,
  type NativeChatAgentPresence
} from '#shared/native-chat/agent-presence/native-chat-agent-presence'
import type { MobileNativeChatAgentRestart } from './use-mobile-native-chat-agent-restart'
import {
  mobileNativeChatAgentRestartFailureText,
  mobileNativeChatAgentRestartProgressText
} from './mobile-native-chat-agent-restart-copy'
import { mobileNativeChatAgentWatchdogText } from './mobile-native-chat-agent-watchdog-copy'
import {
  mobileNativeChatAgentExitActions,
  mobileNativeChatAgentResumeBlocker
} from './mobile-native-chat-agent-exit-actions'
import type { MobileChatAgentWatchdog } from '../../../terminal/host-operations/terminal-reply-schema'
import {
  holdMobileNativeChatSendFirst,
  removeMobileNativeChatOfflineSends
} from '../composer/delivery/mobile-native-chat-offline-sends'

export type MobileNativeChatAgentNoticeAction = {
  /** Untranslated identity for keys; the label is display text. */
  id: string
  label: string
  onPress: () => void
  primary?: boolean
  disabled?: boolean
}

export type MobileNativeChatAgentNotice = {
  text: string
  actions: MobileNativeChatAgentNoticeAction[]
}

/** The line above the composer for an agent that exited from, or came back to, the chat's terminal. */
export function mobileNativeChatAgentNotice(args: {
  presence: NativeChatAgentPresence
  agent: string
  sessionId: string | null
  onShowTerminal: (() => void) | undefined
  onDismissRestart: () => void
  restart?: MobileNativeChatAgentRestart
  /** The host's watchdog verdict; null on older hosts. */
  watchdog?: MobileChatAgentWatchdog | null
  /** Queues the history prompt ahead of the chat's waiting messages, for Restart with history. */
  /** Queues the text ahead of everything waiting; returns its removal. */
  holdFirst?: (text: string) => () => void
  t: Translate
}): MobileNativeChatAgentNotice | null {
  const { presence, restart, t } = args
  const agent = formatAgentTypeLabel(args.agent)
  const phase = restart?.phase ?? { kind: 'idle' }
  const failure =
    phase.kind === 'failed' ? mobileNativeChatAgentRestartFailureText(phase.reason, agent, t) : null
  const restarting = phase.kind === 'restarting'
  const progress = restarting ? mobileNativeChatAgentRestartProgressText(phase, agent, t) : null
  if (presence.exit) {
    const showTerminal = args.onShowTerminal
      ? [
          {
            id: 'show-terminal',
            label: t('session.nativeChatToggleAction.switchToTerminalView', 'Switch to terminal'),
            onPress: args.onShowTerminal
          }
        ]
      : []
    const watchdog = args.watchdog ?? null
    const hostText = mobileNativeChatAgentWatchdogText(watchdog, agent, t)
    const exitText =
      progress ??
      failure ??
      hostText ??
      // An older host's presence read carries no exit code, so the phone names none.
      t(
        'chat.agentPresence.exited',
        '{{agent}} is no longer running in this terminal. Sending is paused so nothing is typed into the shell.',
        { agent }
      )
    // The host's line already says a missing file can't be resumed; a missing session id is said here.
    const noSession =
      restart && !progress && mobileNativeChatAgentResumeBlocker(restart, watchdog) === 'no_session'
        ? t(
            'chat.agentPresence.noSessionToResume',
            "Orca has no session id for this chat, so it can't be resumed."
          )
        : null
    return {
      text: noSession ? `${exitText} ${noSession}` : exitText,
      actions: restart
        ? [
            ...mobileNativeChatAgentExitActions({
              restart,
              watchdog,
              restarting,
              holdFirst: args.holdFirst,
              t
            }),
            ...showTerminal
          ]
        : showTerminal
    }
  }
  if (!presence.restartFrom) {
    return null
  }
  const newConversation = isNativeChatRestartNewConversation(presence.restartFrom, args.sessionId)
  return {
    text:
      progress ??
      failure ??
      (newConversation
        ? t(
            'chat.agentPresence.restartedNewSession',
            '{{agent}} restarted in a new session. Earlier messages are not part of its context.',
            { agent }
          )
        : t('chat.agentPresence.runningAgain', '{{agent}} is running again.', { agent })),
    actions: [
      ...(newConversation && restart?.canResume
        ? [
            {
              id: 'resume-previous',
              label: t('chat.agentPresence.resumePreviousSession', 'Resume previous session'),
              onPress: () => restart.restart('resume'),
              disabled: restarting
            }
          ]
        : []),
      // Dismissing mid-restart would hide a later failure and its retry.
      {
        id: 'dismiss',
        label: t('common.ok', 'OK'),
        onPress: args.onDismissRestart,
        disabled: restarting
      }
    ]
  }
}

/** The chat's agent notice in the reader's language; Switch opens this chat's terminal view. */
export function useMobileNativeChatAgentNotice(
  controller: Pick<
    MobileNativeChatController,
    'nativeChatAgentPresence' | 'nativeChatAgent' | 'setTabView' | 'chatDraftKey'
  >,
  activeSessionTabId: string | null | undefined,
  sessionId: string | null
): MobileNativeChatAgentNotice | null {
  const t = useMobileTranslation()
  const { nativeChatAgentPresence: tracked, nativeChatAgent, setTabView, chatDraftKey } = controller
  return useMemo(
    () =>
      tracked
        ? mobileNativeChatAgentNotice({
            presence: tracked.presence,
            agent: nativeChatAgent ?? '',
            sessionId,
            onShowTerminal: activeSessionTabId
              ? () => setTabView(activeSessionTabId, 'terminal')
              : undefined,
            onDismissRestart: tracked.dismissRestart,
            restart: tracked.restart,
            watchdog: tracked.watchdog,
            holdFirst: chatDraftKey
              ? (text: string) => {
                  const id = holdMobileNativeChatSendFirst(chatDraftKey, text)
                  return () => removeMobileNativeChatOfflineSends(chatDraftKey, [id])
                }
              : undefined,
            t
          })
        : null,
    [tracked, nativeChatAgent, sessionId, activeSessionTabId, setTabView, chatDraftKey, t]
  )
}
