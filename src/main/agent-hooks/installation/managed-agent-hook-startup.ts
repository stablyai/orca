import type { Store } from '../../persistence/loading-store/store'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  ensureAgentHookBirthProof,
  isHookStartupQuitting,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { watchClaudePermissionHookSettings } from './claude-permission-hook-reconcile'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
}): Promise<void> {
  return import('./managed-agent-hook-controls')
    .then(async ({ refreshManagedAgentHookScripts }) => {
      if (!host.isQuitting()) {
        await refreshManagedAgentHookScripts(
          { resolveWindowsRuntimePath: false },
          host.getSettings()
        )
      }
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

/** Register desktop Codex and managed agent hook passes behind any pending new-profile check. */
export function startDesktopAgentHooks(host: {
  store: BirthProofStore & {
    getSettings: () => StartupHookSettings
    onSettingsChanged?: Store['onSettingsChanged']
  }
  providerMaintenanceReady: Promise<void>
  isPackaged: boolean
  installManagedHooks: boolean
  isQuitting: () => boolean
  resolveCodexAccountHomes: () => string[]
  resolveCodexLaunchHome: () => string | null
}): () => void {
  const birthProof = ensureAgentHookBirthProof(host.store)
  const pathReady = host.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve()
  const stopPermissionWatch = host.installManagedHooks
    ? watchClaudePermissionHookSettings(host.store, host.isQuitting)
    : undefined
  let disposed = false
  const startManaged = () => {
    void reconcileStartupManagedAgentHooks({
      getSettings: () => host.store.getSettings(),
      isQuitting: birthProof ? () => isHookStartupQuitting(host.store) : host.isQuitting,
      shouldHydrateShellPath: host.isPackaged
    })
  }
  const isCodexEnabled = () =>
    !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.store.getSettings(), 'codex')
  startCodexHooks({
    startAfter: host.providerMaintenanceReady,
    // pathReady is not releasable by early pane spawns, so Codex reconcile never outraces birthProof.
    pathReady: birthProof ? Promise.all([birthProof, pathReady]) : pathReady,
    isEnabled: birthProof
      ? () => !isHookStartupQuitting(host.store) && isCodexEnabled()
      : isCodexEnabled,
    resolveAccountHomes: host.resolveCodexAccountHomes,
    resolveLaunchHome: host.resolveCodexLaunchHome
  })
  runAfterAgentHookBirthProof(birthProof, () => {
    if (!disposed && host.installManagedHooks) {
      startManaged()
    }
  })
  return () => {
    disposed = true
    stopPermissionWatch?.()
  }
}
