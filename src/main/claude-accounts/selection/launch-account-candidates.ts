import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getSelectedClaudeAccountIdForTarget } from './runtime-selection'

export type LaunchAccountCandidate = {
  id: string
  email: string
  current: boolean
}

/** The saved Claude accounts as a plugin sees them at launch. `current` marks the host's selection. */
export function launchAccountCandidates(
  accounts: readonly ClaudeManagedAccount[],
  settings: Partial<
    Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
  >
): LaunchAccountCandidate[] {
  const selected = getSelectedClaudeAccountIdForTarget(settings, {
    runtime: 'host',
    wslDistro: null
  })
  return accounts.map((account) => ({
    id: account.id,
    email: account.email,
    current: account.id === selected
  }))
}
