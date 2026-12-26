import { translate } from '@/i18n/i18n'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import type { CliConversationRowAgent } from '../../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'

export function cliConversationExitGuidance(
  agent: CliConversationRowAgent,
  fromTerminal = false
): string {
  const values = { agent: agentLabel(agent) }
  return fromTerminal
    ? translate(
        'components.native-chat.resumeInNewChat.exitUnconfirmedFromTerminal',
        '{{agent}} is still running this conversation in this terminal. Quit {{agent}} here, then open this conversation from Session History.',
        values
      )
    : translate(
        'components.native-chat.resumeInNewChat.exitUnconfirmed',
        '{{agent}} is running this conversation in another terminal. Quit it there or close that terminal, then try again.',
        values
      )
}

export function cliConversationNotSavedYet(agent: CliConversationRowAgent): string {
  return translate(
    'components.native-chat.resumeInNewChat.notSavedYet',
    "{{agent}} hasn't saved this conversation yet. Try again after it replies.",
    { agent: agentLabel(agent) }
  )
}
