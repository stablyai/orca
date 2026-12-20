import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { recordManagedHookInstallFailure } from './install-telemetry'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
}): void {
  const enabledAtStart = isAgentStatusHooksEnabled(host.getSettings())
  void import('./managed-agent-hook-controls')
    .then(({ installManagedAgentHooks: installHooks, refreshManagedAgentHookScripts }) => {
      if (host.isQuitting()) {
        return
      }
      if (!enabledAtStart) {
        return refreshManagedAgentHookScripts({
          shouldContinue: () => !host.isQuitting()
        })
      }
      const settings = host.getSettings()
      if (!isAgentStatusHooksEnabled(settings)) {
        return
      }
      return installHooks(settings, {
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      }).then(() => undefined)
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}
