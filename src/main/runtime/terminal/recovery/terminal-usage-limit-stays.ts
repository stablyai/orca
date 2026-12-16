import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { workspaceRunsOwnAccount } from '../../../providers/accounts/workspace-account-pin'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import type { TerminalLimitSwitchOutcome } from './terminal-usage-limit-detect'

/** Panes that must stay on their account: a workspace pin, or an Antigravity pane whose chat changed. */
export function terminalPaneStaysOutcome(
  adapter: AutomaticSwitchAdapter,
  row: AgentStatusIpcPayload,
  pane: AutomaticSwitchTerminalPane,
  limit: AutomaticSwitchTerminalLimit | null
): TerminalLimitSwitchOutcome | undefined {
  if (workspaceRunsOwnAccount(adapter.provider, pane.pty)) {
    const reasonText = automaticAccountSwitchReasonText('workspace-pinned', adapter.label)
    return limit ? { outcome: 'unmoved', reasonText } : { outcome: 'unmoved' }
  }
  const session = pane.session?.id
  if (
    adapter.provider === 'antigravity' &&
    (!session || (row.providerSession && row.providerSession.id !== session))
  ) {
    return { outcome: 'unmoved' }
  }
  return undefined
}
