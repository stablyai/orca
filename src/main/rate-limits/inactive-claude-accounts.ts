import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  getSelectedClaudeAccountIdForTarget,
  type NormalizedClaudeAccountSelectionTarget
} from '../claude-accounts/selection/runtime-selection'
import type { InactiveClaudeAccount } from './providers/claude/claude-managed-account-usage'

/** Every Claude login but the shown place's own, which the poll reads: also those selected elsewhere. */
export function resolveInactiveClaudeAccounts(
  settings: Pick<
    GlobalSettings,
    | 'claudeManagedAccounts'
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
  >,
  shown: NormalizedClaudeAccountSelectionTarget
): InactiveClaudeAccount[] {
  // Without a distro name the selection can fall back to another distro's account, so leave none out.
  const shownId =
    shown.runtime === 'wsl' && shown.wslDistro === null
      ? null
      : getSelectedClaudeAccountIdForTarget(settings, shown)
  const inactive: InactiveClaudeAccount[] = settings.claudeManagedAccounts
    .filter((account) => account.id !== shownId)
    .map((account) => ({
      id: account.id,
      managedAuthRuntime: account.managedAuthRuntime,
      wslDistro: account.wslDistro,
      wslLinuxAuthPath: account.wslLinuxAuthPath,
      lastAuthenticatedAt: account.lastAuthenticatedAt,
      signedOutAt: account.signedOutAt
    }))
  // System default has no saved id, so it is read under its own key.
  return shown.runtime === 'host' && shownId === null
    ? inactive
    : [...inactive, { id: HOST_SYSTEM_DEFAULT_USAGE_IDS.claude }]
}
