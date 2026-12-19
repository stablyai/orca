import type { Translate } from '../../../i18n/mobile-i18n'
import type { PaneAgentRestartRefusal } from '../../../../../src/shared/native-chat/agent-presence/pane-agent-restart-contract'

/** Why a Resume or Start new session did not bring the agent back. */
export function mobileNativeChatAgentRestartFailureText(
  reason: PaneAgentRestartRefusal | 'history_unavailable',
  agent: string,
  t: Translate
): string {
  switch (reason) {
    case 'no_resume':
      return t(
        'chat.agentPresence.failed.noResume',
        'Orca has no {{agent}} session to resume in this terminal. Start a new session instead.',
        { agent }
      )
    case 'held_elsewhere':
      return t(
        'chat.agentPresence.failed.heldElsewhere',
        'Another terminal is already running this {{agent}} session.',
        { agent }
      )
    case 'suspended':
      return t(
        'chat.agentPresence.failed.suspended',
        '{{agent}} is suspended in this terminal. Bring it back with fg instead of resuming it again.',
        { agent }
      )
    case 'pane_unavailable':
      return t(
        'chat.agentPresence.failed.paneUnavailable',
        'This terminal is not open in an Orca window on your computer, so {{agent}} cannot be restarted in it.',
        { agent }
      )
    case 'no_launch_command':
      return t(
        'chat.agentPresence.failed.noLaunchCommand',
        'Orca could not build a command to start {{agent}} here.',
        { agent }
      )
    case 'history_unavailable':
      return t(
        'chat.agentPresence.failed.historyUnavailable',
        "Orca couldn't load this chat's saved history, so no new {{agent}} session was started. Try again, or start fresh without it.",
        { agent }
      )
    case 'failed':
      return t(
        'chat.agentPresence.failed.didNotStart',
        '{{agent}} did not start. Check the terminal, then try again.',
        { agent }
      )
  }
}
