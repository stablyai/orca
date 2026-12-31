import { translate } from '../../../i18n/mobile-i18n'
import { sayMobileAgentSessionFailure } from './agent-session-failure-copy'
import {
  readAgentSessionWslOffline,
  wslOfflineSentence
} from '#shared/agent-session/failures/agent-session-wsl-offline'
import type { AgentSessionRefusalReference } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'

function displayNameFor(agent: string, agentLabel?: string): string {
  return (
    agentLabel?.trim() ||
    (isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : formatAgentTypeLabel(agent))
  )
}

export const unconfirmedMessage = (agent: string, agentLabel?: string): string =>
  translate(
    'chat.agentSession.launchUnconfirmed',
    'The {{agent}} chat result could not be confirmed.',
    { agent: displayNameFor(agent, agentLabel) }
  )

export const probeUnansweredMessage = (): string =>
  translate(
    'chat.agentSession.hostUnanswered',
    'The host didn’t answer. Reconnect, then try again.'
  )

export const failedMessage = (agent: string, agentLabel?: string): string =>
  translate('chat.agentSession.launchFailed', 'Could not open {{agent}} chat.', {
    agent: displayNameFor(agent, agentLabel)
  })

/** Why a chat in an offline WSL project was refused; null for any other refusal. */
export function offlineRefusalMessage(
  refusal: AgentSessionRefusalReference | undefined
): string | null {
  const details = refusal?.details
  return details && 'wslOffline' in details
    ? wslOfflineSentence(
        readAgentSessionWslOffline(details.wslOffline),
        sayMobileAgentSessionFailure
      )
    : null
}
