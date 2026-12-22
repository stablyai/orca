import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { workspaceRunsOwnAccount } from '../../../providers/accounts/workspace-account-pin'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import type { TerminalLimitSwitchOutcome } from './terminal-usage-limit-detect'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import { noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'

type SpentAccount = { account: string | null; turnEndedAt: number; now: number }

export function pinnedPaneOutcome(
  adapter: AutomaticSwitchAdapter,
  limit: AutomaticSwitchTerminalLimit | null,
  spent?: SpentAccount
): TerminalLimitSwitchOutcome {
  // The pinned account is still spent (host selection or not), and no switch records it here.
  if (limit && spent) {
    const { account, turnEndedAt, now } = spent
    const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
    noteFreshOffHostLimit(adapter, account, limit, turnEndedAt, resetAt, now)
  }
  const reasonText = automaticAccountSwitchReasonText('workspace-pinned', adapter.label)
  return limit ? { outcome: 'unmoved', reasonText } : { outcome: 'unmoved' }
}

/** Panes that must stay on their account: a workspace pin, or a pane whose chat changed. */
export function terminalPaneStaysOutcome(
  adapter: AutomaticSwitchAdapter,
  row: AgentStatusIpcPayload,
  pane: AutomaticSwitchTerminalPane,
  limit: AutomaticSwitchTerminalLimit | null,
  isRestored: boolean,
  spent?: SpentAccount
): TerminalLimitSwitchOutcome | undefined {
  if (workspaceRunsOwnAccount(adapter.provider, pane.pty)) {
    return pinnedPaneOutcome(adapter, limit, spent)
  }
  const agy = adapter.provider === 'antigravity'
  const session = pane.session?.id
  if (
    (agy && !session) ||
    ((agy || isRestored) && session && row.providerSession && row.providerSession.id !== session)
  ) {
    return { outcome: 'unmoved' }
  }
  return undefined
}
