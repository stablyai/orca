import type { Store } from '../persistence/loading-store/store'
import { scheduleTerminalUpkeep } from '../pty/history/desktop-terminal-upkeep'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

// Main replays the first window load to each replacement core.
export function createDesktopCoreUpkeep({
  runtime,
  store,
  userDataPath
}: {
  runtime: OrcaRuntimeService
  store: Store
  userDataPath: string
}): { start: () => void; dispose: () => void } {
  let stopped = false
  let stopTerminalUpkeep: (() => void) | undefined
  let warmup: ReturnType<typeof setTimeout> | undefined
  const start = (): void => {
    if (stopped || stopTerminalUpkeep) {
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
  return {
    start,
    dispose() {
      stopped = true
      clearTimeout(warmup)
      stopTerminalUpkeep?.()
    }
  }
}
