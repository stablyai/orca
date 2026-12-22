import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../shared/agent-accounts/host-system-default-usage'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { normalizeClaudeRuntimeSelection } from '../claude-accounts/selection/runtime-selection'
import type { InactiveClaudeAccount } from './providers/claude/claude-managed-account-usage'

/** Claude logins the live meter does not read, plus the host System default while a saved host
 *  account is selected. */
export function resolveInactiveClaudeAccounts(
  settings: GlobalSettings,
  liveRuntime: 'host' | 'wsl'
): InactiveClaudeAccount[] {
  const selection = normalizeClaudeRuntimeSelection(settings)
  // The host selection is read here while the live meter reads a WSL lane, or it has no reading.
  const liveHost = liveRuntime === 'host' ? selection.host : null
  const activeIds = new Set([liveHost, ...Object.values(selection.wsl)].filter(Boolean))
  const inactive = settings.claudeManagedAccounts
    .filter((account) => !activeIds.has(account.id))
    .map((account) => ({
      id: account.id,
      managedAuthRuntime: account.managedAuthRuntime,
      wslDistro: account.wslDistro,
      wslLinuxAuthPath: account.wslLinuxAuthPath
    }))
  // System default has no saved id, so it is read under its own key while a saved host account is selected.
  return selection.host ? [...inactive, { id: HOST_SYSTEM_DEFAULT_USAGE_IDS.claude }] : inactive
}
