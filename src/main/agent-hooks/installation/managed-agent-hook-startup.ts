import { isAgentHookInstallEnabled } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabled } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  ensureAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

export function shouldContinueManagedHookStartup(
  isQuitting: boolean,
  settings: StartupHookSettings | null,
  agent: AgentHookTarget
): boolean {
  return !isQuitting && isAgentHookInstallEnabled(settings, agent)
}

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
}): void {
  if (!isAgentStatusHooksEnabled(host.getSettings())) {
    return
  }
  void import('./managed-agent-hook-controls')
    .then(({ installManagedAgentHooks: installHooks }) => {
      if (host.isQuitting()) {
        return
      }
      return installHooks(host.getSettings(), {
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentHookInstallEnabled(host.getSettings(), agent)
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
  startCodexHooks({
    startAfter: host.providerMaintenanceReady,
    // pathReady is not releasable by early pane spawns, so Codex reconcile never outraces birthProof.
    pathReady: birthProof ? Promise.all([birthProof, pathReady]) : pathReady,
    isEnabled: () => isAgentHookInstallEnabled(host.store.getSettings(), 'codex'),
    resolveLaunchHome: host.resolveCodexLaunchHome
  })
  if (host.installManagedHooks) {
    runAfterAgentHookBirthProof(birthProof, () => {
      reconcileStartupManagedAgentHooks({
        getSettings: () => host.store.getSettings(),
        isQuitting: host.isQuitting,
        shouldHydrateShellPath: host.isPackaged
      })
    })
  }
}
