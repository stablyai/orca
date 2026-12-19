import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import {
  isNativeChatRestartNewConversation,
  nativeChatAgentExitWording,
  type NativeChatAgentExit,
  type NativeChatAgentPresence
} from '../../../../../../shared/native-chat/agent-presence/native-chat-agent-presence'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import { NativeChatActionButton } from '../../composer/controls/NativeChatActionButton'
import type { NativeChatAgentRestart } from './use-native-chat-agent-restart'
import { nativeChatAgentRestartFailureText } from './native-chat-agent-restart-copy'
import { nativeChatAgentWatchdogText } from './native-chat-agent-watchdog-copy'
import {
  nativeChatAgentExitActionList,
  nativeChatAgentResumeBlocker,
  type NativeChatAgentWatchdogControls
} from './native-chat-agent-exit-actions'

/** The composer's status line for an agent that exited or came back in this terminal. */
export function nativeChatAgentPresenceNotices(args: {
  presence: NativeChatAgentPresence
  agent: AgentType
  sessionId: string | null
  onShowTerminal?: () => void
  onDismissRestart: () => void
  restart?: NativeChatAgentRestart
  /** The host's watchdog, the messages kept for the agent, and the actions beyond Resume / Start new. */
  watchdog?: NativeChatAgentWatchdogControls
  t?: Translate
}): NativeChatComposerNotice[] {
  const t = args.t ?? translate
  const agent = formatAgentTypeLabel(args.agent)
  const phase = args.restart?.phase ?? { kind: 'idle' }
  const failure =
    phase.kind === 'failed' ? nativeChatAgentRestartFailureText(phase.reason, agent, t) : null
  const restarting = phase.kind === 'restarting'
  const progress = restarting
    ? phase.mode === 'resume'
      ? t('components.native-chat.agentPresence.resuming', 'Resuming {{agent}}…', { agent })
      : t('components.native-chat.agentPresence.starting', 'Starting a new {{agent}} session…', {
          agent
        })
    : null
  if (args.presence.exit) {
    const watchdog = args.watchdog
    const hostText = nativeChatAgentWatchdogText(watchdog?.state ?? null, agent, t)
    const held = watchdog?.heldCount
      ? t(
          'components.native-chat.agentWatchdog.held',
          'Your waiting messages are sent once {{agent}} is running again.',
          { agent }
        )
      : null
    const blocker = args.restart ? nativeChatAgentResumeBlocker(args.restart, watchdog) : null
    // The host's line already says a missing file can't be resumed; a missing session id is said here.
    const noSession =
      blocker === 'no_session'
        ? t(
            'components.native-chat.agentPresence.noSessionToResume',
            "Orca has no session id for this chat, so it can't be resumed."
          )
        : null
    const exitText =
      progress ?? failure ?? hostText ?? nativeChatAgentExitText(args.presence.exit, agent, t)
    const text = noSession && !progress ? `${exitText} ${noSession}` : exitText
    return [
      {
        key: 'agent-exited',
        kind: 'host',
        tone: 'warning',
        text: held ? `${text} ${held}` : text,
        ...(watchdog?.state?.phase === 'restarting' && !restarting
          ? hostRestartingActions(watchdog, args.onShowTerminal, t)
          : exitActions(args.restart, restarting, args.onShowTerminal, t, watchdog))
      }
    ]
  }
  if (!args.presence.restartFrom) {
    return []
  }
  const newConversation = isNativeChatRestartNewConversation(
    args.presence.restartFrom,
    args.sessionId
  )
  const restart = args.restart
  return [
    {
      key: 'agent-restarted',
      kind: 'host',
      tone: 'muted',
      text:
        progress ??
        failure ??
        (newConversation
          ? t(
              'components.native-chat.agentPresence.restartedNewSession',
              '{{agent}} restarted in a new session. Earlier messages are not part of its context.',
              { agent }
            )
          : t('components.native-chat.agentPresence.runningAgain', '{{agent}} is running again.', {
              agent
            })),
      ...(newConversation && restart?.canResume
        ? {
            action: {
              label: t(
                'components.native-chat.agentPresence.resumePreviousSession',
                'Resume previous session'
              ),
              onClick: () => restart.restart('resume'),
              disabled: restarting
            }
          }
        : {}),
      // Dismissing mid-restart would hide a later failure and its retry.
      ...(restarting ? {} : { onDismiss: args.onDismissRestart })
    }
  ]
}

/** While the host resumes the agent on its own: only stopping that, or a look at the terminal. */
function hostRestartingActions(
  watchdog: NativeChatAgentWatchdogControls,
  onShowTerminal: (() => void) | undefined,
  t: Translate
): Pick<NativeChatComposerNotice, 'action'> {
  return {
    action: {
      label: t('components.native-chat.agentWatchdog.stopRetrying', 'Stop retrying'),
      onClick: watchdog.onStopRetrying,
      status: onShowTerminal ? (
        <NativeChatActionButton
          label={t('components.native-chat.toggle.showTerminal', 'Show terminal')}
          onClick={onShowTerminal}
        />
      ) : null
    }
  }
}

function exitActions(
  restart: NativeChatAgentRestart | undefined,
  restarting: boolean,
  onShowTerminal: (() => void) | undefined,
  t: Translate,
  watchdog?: NativeChatAgentWatchdogControls
): Pick<NativeChatComposerNotice, 'action'> {
  const showTerminal = onShowTerminal ? (
    <NativeChatActionButton
      label={t('components.native-chat.toggle.showTerminal', 'Show terminal')}
      onClick={onShowTerminal}
    />
  ) : null
  if (!restart) {
    return onShowTerminal
      ? {
          action: {
            label: t('components.native-chat.toggle.showTerminal', 'Show terminal'),
            onClick: onShowTerminal,
            primary: true
          }
        }
      : {}
  }
  const actions = nativeChatAgentExitActionList(restart, watchdog, t)
  const [primary, ...rest] = actions
  return {
    action: {
      label: primary.label,
      onClick: primary.onClick,
      primary: true,
      disabled: restarting || primary.disabled === true,
      status: (
        <>
          {rest.map((action) => (
            <NativeChatActionButton
              key={action.label}
              label={action.label}
              disabled={(restarting && action.restarts) || action.disabled === true}
              onClick={action.onClick}
            />
          ))}
          {showTerminal}
        </>
      )
    }
  }
}

function nativeChatAgentExitText(exit: NativeChatAgentExit, agent: string, t: Translate): string {
  const wording = nativeChatAgentExitWording(exit.exitCode)
  switch (wording.kind) {
    case 'killed':
      return t(
        'components.native-chat.agentPresence.killed',
        '{{agent}} was killed (exit {{code}}, often out of memory). Sending is paused so nothing is typed into the shell.',
        { agent, code: wording.code }
      )
    case 'signal':
      return t(
        'components.native-chat.agentPresence.stoppedBySignal',
        '{{agent}} was stopped by {{signal}} (exit {{code}}). Sending is paused so nothing is typed into the shell.',
        { agent, signal: wording.signal, code: wording.code }
      )
    case 'code':
      return t(
        'components.native-chat.agentPresence.exitedWithCode',
        '{{agent}} exited (exit {{code}}). Sending is paused so nothing is typed into the shell.',
        { agent, code: wording.code }
      )
    case 'plain':
      return t(
        'components.native-chat.agentPresence.exited',
        '{{agent}} is no longer running in this terminal. Sending is paused so nothing is typed into the shell.',
        { agent }
      )
  }
}
