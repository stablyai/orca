import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { AccountSwitchAgent } from './account-switch-copy'

/** The switch worked, but the code that moves running sessions to the new account did not load. */
export function warnRunningSessionsUnchecked(agent: AccountSwitchAgent): void {
  toast.warning(
    translate(
      'accounts.switchSessions.notChecked',
      "Couldn't check for running {{agent}} sessions. Any still running stay on the previous account until you restart them.",
      { agent: tuiAgentDisplayName(agent) ?? agent }
    ),
    { id: `running-sessions-unchecked-${agent}` }
  )
}
