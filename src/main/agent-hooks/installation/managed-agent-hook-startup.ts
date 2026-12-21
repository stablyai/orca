import { readAgentHookAdmissionPhase } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  ensureAgentHookBirthProof,
  isHookStartupQuitting,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
}): void {
  void import('./managed-agent-hook-controls')
    .then(async ({ installManagedAgentHooks: installHooks, refreshManagedAgentHookScripts }) => {
      if (host.isQuitting()) {
        return
      }
      const settings = host.getSettings()
      if (!isAgentStatusHooksEnabled(settings)) {
        if (readAgentHookAdmissionPhase(settings) === null) {
          await refreshManagedAgentHookScripts({ resolveWindowsRuntimePath: false })
        }
        return
      }
      await installHooks(settings, {
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      })
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

/** Register desktop Codex and managed agent hook passes behind any pending new-profile check. */
export function startDesktopAgentHooks(host: {
  store: BirthProofStore & { getSettings: () => StartupHookSettings }
  providerMaintenanceReady: Promise<void>
  isPackaged: boolean
  installManagedHooks: boolean
  isQuitting: () => boolean
  resolveCodexLaunchHome: () => string | null
}): void {
  const birthProof = ensureAgentHookBirthProof(host.store)
  const pathReady = host.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve()
  const isCodexEnabled = () => {
    const settings = host.store.getSettings()
    return (
      isAgentStatusHooksEnabledForAgent(settings, 'codex') &&
      (readAgentHookAdmissionPhase(settings) === null || !host.isQuitting())
    )
  }
  startCodexHooks({
    startAfter: host.providerMaintenanceReady,
    // pathReady is not releasable by early pane spawns, so Codex reconcile never outraces birthProof.
    pathReady: birthProof ? Promise.all([birthProof, pathReady]) : pathReady,
    isEnabled: birthProof
      ? () => !isHookStartupQuitting(host.store) && isCodexEnabled()
      : isCodexEnabled,
    prepareManagedHome: (home) => {
      if (readAgentHookAdmissionPhase(host.store.getSettings()) === null) {
        return undefined
      }
      return import('../../codex/hooks/installation/hook-service').then(
        async ({ codexHookService }) => {
          if (!host.isQuitting() && isCodexEnabled() && host.resolveCodexLaunchHome() === home) {
            await codexHookService.prepareRuntimeHomeForLaunch(
              home,
              undefined,
              isCodexEnabled,
              false
            )
          }
        }
      )
    },
    resolveLaunchHome: host.resolveCodexLaunchHome
  })
  if (host.installManagedHooks) {
    runAfterAgentHookBirthProof(birthProof, () =>
      reconcileStartupManagedAgentHooks({
        getSettings: () => host.store.getSettings(),
        isQuitting: birthProof ? () => isHookStartupQuitting(host.store) : host.isQuitting,
        shouldHydrateShellPath: host.isPackaged
      })
    )
  }
}
