import { BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL as windowLoaded } from '#shared/backend/backend-telemetry-ipc-channels'
import type { Store } from '../persistence/loading-store/store'
import { scheduleTerminalUpkeep } from '../pty/history/desktop-terminal-upkeep'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'

// Desktop IPC is installed after readiness. Main replays the first load to each replacement core.
export function installDesktopCoreUpkeep({
  registrar,
  runtime,
  store,
  userDataPath
}: {
  registrar: BackendCoreIpcHost['registrar']
  runtime: OrcaRuntimeService
  store: Store
  userDataPath: string
}): () => void {
  let stopped = false
  let stopTerminalUpkeep: (() => void) | undefined
  let warmup: ReturnType<typeof setTimeout> | undefined
  const start = (event: { sender: { id: number } }): void => {
    if (stopped || stopTerminalUpkeep || event.sender.id !== 0) {
      return
    }
    stopTerminalUpkeep = scheduleTerminalUpkeep(store, { requireInventory: true })
    warmup = setTimeout(() => runtime.parts.host.noteAgentLaunchStartupSettled(), 1_500)
    warmup.unref()
    if (store.getSshTargets().length > 0) {
      void import('../ssh/authentication/ssh2-module-load').then(({ preloadSsh2 }) => {
        if (!stopped) {
          preloadSsh2()
        }
      })
    }
    void import('../orcad/artifact-slots/orcad-artifact-cache-retention')
      .then(({ pruneDesktopOrcadArtifactCache }) =>
        stopped ? undefined : pruneDesktopOrcadArtifactCache(userDataPath)
      )
      .catch((error) => console.warn('[orcad-artifacts] Failed to bound the slot cache:', error))
    void Promise.all([
      import('../codex/history/index/codex-state-db-backfill-recovery'),
      import('../codex/configuration/homes/codex-home-paths')
    ])
      .then(
        async ([
          { startCodexStateDbBackfillRecoveryInBackground },
          { getOrcaManagedCodexHomePath }
        ]) => {
          if (!stopped) {
            await startCodexStateDbBackfillRecoveryInBackground(getOrcaManagedCodexHomePath())
          }
        }
      )
      .catch((error) => console.warn('[codex] Failed to recover state:', error))
  }
  registrar.on(windowLoaded, start)
  return () => {
    stopped = true
    registrar.removeListener?.(windowLoaded, start)
    clearTimeout(warmup)
    stopTerminalUpkeep?.()
  }
}
