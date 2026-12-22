import { AutomaticAccountRecoveryCoordinator } from '../../../providers/accounts/automatic-account-recovery'
import type { HostAutomaticSwitchAdapterDeps } from './automatic-switch-host-adapters'

export function installHostAccountRecovery(deps: HostAutomaticSwitchAdapterDeps): void {
  new AutomaticAccountRecoveryCoordinator({
    settings: deps.settings,
    saveState: (patch) => deps.requireStore().updateSettings?.(patch),
    onSettingsChanged: (listener) =>
      deps
        .requireStore()
        .onSettingsChanged?.((updates) => listener(updates as Readonly<Record<string, unknown>>)),
    rateLimits: deps.usageRateLimits,
    ...(deps.onRateLimits
      ? {
          rateLimitsSource: {
            usageRateLimits: deps.usageRateLimits,
            onRateLimits: deps.onRateLimits
          }
        }
      : {}),
    hostAccountSelection: deps.hostAccountSelection,
    launchEnv: (provider, settings) => ({
      ...process.env,
      ...deps.structuredAgentLaunchEnv(provider, settings)
    }),
    hostLaunchHome: deps.hostLaunchHome,
    now: Date.now
  })
}
