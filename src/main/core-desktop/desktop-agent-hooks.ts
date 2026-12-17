import { startCodexHooks } from '../codex/hooks/reconciliation/codex-hook-reconcile'
import { hydrateAgentCliShellPath } from '../agent-hooks/installation/local-agent-cli-presence'
import { isAgentStatusHooksEnabledForAgent } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { reconcileStartupManagedAgentHooks } from '../agent-hooks/installation/managed-agent-hook-startup'
import { shouldInstallManagedHooks } from '../startup/configure-process'
import type { DesktopCoreComposition } from './desktop-core-composition-types'
import type { DesktopProviderAccounts } from '../startup/agent-accounts/desktop-provider-accounts'

export function startDesktopAgentHooks(
  { native, store, paths }: DesktopCoreComposition,
  accounts: DesktopProviderAccounts,
  providerMaintenanceReady: Promise<void>
): void {
  // Register launch reconciliation now; defer background probes and scratch cleanup until first paint.
  startCodexHooks({
    startAfter: providerMaintenanceReady,
    pathReady: paths.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve(),
    isEnabled: () => isAgentStatusHooksEnabledForAgent(store.getSettings(), 'codex'),
    resolveLaunchHome: accounts.launchHome
  })
  if (shouldInstallManagedHooks(!paths.isPackaged)) {
    reconcileStartupManagedAgentHooks({
      getSettings: () => store.getSettings(),
      isQuitting: native.isQuitting,
      shouldHydrateShellPath: paths.isPackaged
    })
  }
}
