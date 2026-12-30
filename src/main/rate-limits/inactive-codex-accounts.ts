import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { NormalizedCodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import { getSelectedCodexAccountIdForTarget } from '../codex-accounts/account-management/runtime-selection'
import { getSystemCodexHomePath } from '../codex/configuration/homes/codex-home-paths'
import {
  inactiveCodexHomeUnlessStopped,
  type ResolvedCodexManagedHome
} from './inactive-codex-home'
import type { InactiveCodexAccountInfo } from './service/service-types'

const codexHostSystemDefaultUsage: InactiveCodexAccountInfo = {
  id: HOST_SYSTEM_DEFAULT_USAGE_IDS.codex,
  readingAccount: { accountId: null, runtime: 'host', wslDistro: null },
  resolveHome: () => ({
    kind: 'ready',
    managedHomePath: getSystemCodexHomePath(),
    backendUsageOnly: true
  })
}

/** Every Codex login but the shown place's own, which the poll reads: also those selected elsewhere. */
export function resolveInactiveCodexAccounts(
  settings: Pick<
    GlobalSettings,
    'codexManagedAccounts' | 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'
  >,
  shown: NormalizedCodexAccountSelectionTarget,
  resolveManagedHome: (
    account: CodexManagedAccount
  ) => ResolvedCodexManagedHome | Promise<ResolvedCodexManagedHome>
): InactiveCodexAccountInfo[] {
  // Without a distro name the selection can fall back to another distro's account, so leave none out.
  const shownId =
    shown.runtime === 'wsl' && shown.wslDistro === null
      ? null
      : getSelectedCodexAccountIdForTarget(settings, shown)
  const inactive = settings.codexManagedAccounts
    .filter((account) => account.id !== shownId)
    .map((account) => ({
      id: account.id,
      ...(account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt
        ? { signedOut: true }
        : {}),
      ...(account.managedHomeRuntime === 'wsl'
        ? account.wslDistro
          ? {
              readingAccount: {
                accountId: account.id,
                runtime: 'wsl' as const,
                wslDistro: account.wslDistro
              }
            }
          : {}
        : {
            readingAccount: { accountId: account.id, runtime: 'host' as const, wslDistro: null }
          }),
      resolveHome: async () => inactiveCodexHomeUnlessStopped(await resolveManagedHome(account))
    }))
  // First, so its HTTP read starts alongside the first saved account's app-server probe.
  return shown.runtime === 'host' && shownId === null
    ? inactive
    : [codexHostSystemDefaultUsage, ...inactive]
}
