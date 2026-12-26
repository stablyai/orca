import { translate } from '../../../i18n/mobile-i18n'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'

export const unconfirmedMessage = (agent: TuiAgent): string =>
  translate(
    'chat.agentSession.launchUnconfirmed',
    'The {{agent}} chat result could not be confirmed.',
    { agent: TUI_AGENT_DISPLAY_NAMES[agent] }
  )

export const failedMessage = (agent: TuiAgent): string =>
  translate('chat.agentSession.launchFailed', 'Could not open {{agent}} chat.', {
    agent: TUI_AGENT_DISPLAY_NAMES[agent]
  })
