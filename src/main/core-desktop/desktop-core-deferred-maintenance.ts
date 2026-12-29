import type { DesktopCore } from './desktop-core'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'
import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'
import { registerWorkspaceCleanupRunnerLoader } from '../workspaces/cleanup/workspace-cleanup-runner-registry'
import { createWorkspaceCleanupRunnerGate } from '../workspaces/cleanup/workspace-cleanup-runner-gate'
import { worktreeRemovalLifetime } from '../workspaces/removal/worktree-removal-lifetime'
import { wslHostsServing } from '../wsl/host-lifecycle/wsl-host-gate'
import { hasWslMoveJournalFiles } from '../startup/wsl-move-startup-probe'
import { afterAgentHookDecision } from '../agent-hooks/installation/agent-hook-host-settings'

const STAR_NAG_IPC_CHANNELS = [
  'star-nag:dismiss',
  'star-nag:later',
  'star-nag:complete',
  'star-nag:disable',
  'star-nag:openWeb',
  'star-nag:starOrca',
  'star-nag:forceShow',
  'star-nag:watchRecorder',
  'star-nag:agentValueMoment',
  'star-nag:showAgentValueMoment'
] as const

// Headless serve has no first window; timer fallback must still sweep trash.
export const WORKTREE_TRASH_SWEEP_FALLBACK_MS = 15_000

export function registerDeferredDesktopCoreServices(
  core: DesktopCore,
  runtime: OrcaRuntimeService,
  store: Store,
  isQuitting: () => boolean,
  providerMaintenanceReady: Promise<void>
): void {
  const cleanupRunner = createWorkspaceCleanupRunnerGate({
    runtime,
    store,
    isQuitting,
    load: (afterRuleLessStartup) =>
      import('../workspaces/cleanup/workspace-cleanup-runner-startup').then(
        ({ startWorkspaceCleanupRunner }) =>
          startWorkspaceCleanupRunner(runtime, store, afterRuleLessStartup)
      )
  })
  registerWorkspaceCleanupRunnerLoader(runtime, cleanupRunner.ensure)

  const ensureStarNag = memoizeSuccessfulLoad(() =>
    import('../star-nag/service').then(({ StarNagService }) => {
      const starNag = new StarNagService(store, core.stats!)
      core.starNag = starNag
      starNag.start()
      return starNag
    })
  )
  registerLazyIpcHandleGroup(STAR_NAG_IPC_CHANNELS, async (ipc) => {
    const starNag = await ensureStarNag()
    starNag.registerIpcHandlers(ipc)
  })

  void providerMaintenanceReady.then(async () => {
    if (isQuitting()) {
      return
    }
    const [{ scheduleStalePluginGitTempSweep }] = await Promise.all([
      import('../plugins/installation/plugin-git-temp-sweep'),
      cleanupRunner
        .startAtLaunch()
        .catch((error: unknown) =>
          console.warn('[workspace-cleanup] deferred startup failed:', error)
        ),
      import('../workspaces/status-sync/pr-status-sync-runner')
        .then(({ startPRStatusSyncRunner }) => {
          if (!isQuitting()) {
            core.stopPRStatusSync = startPRStatusSyncRunner(runtime, store)
          }
        })
        .catch((error: unknown) =>
          console.warn('[pr-status-sync] deferred startup failed:', error)
        ),
      ensureStarNag().catch((error: unknown) =>
        console.warn('[star-nag] deferred startup failed:', error)
      )
    ])
    if (!isQuitting()) {
      scheduleStalePluginGitTempSweep()
    }
  })
}

export function scheduleDeferredMaintenance(
  runtime: OrcaRuntimeService,
  store: Store,
  deps: {
    paths: { userData: string }
    native: { afterFirstWindowShown(task: () => void, fallbackMs: number): void }
  },
  releaseProviderMaintenance: () => void
): void {
  const { paths, native } = deps
  const afterFirstWindow = (task: () => void): void =>
    native.afterFirstWindowShown(task, WORKTREE_TRASH_SWEEP_FALLBACK_MS)
  // Finish recorded deletes and old trash left across crashes; defer disk sweeps so they do not compete with first paint/catalog hydration.
  afterFirstWindow(() => {
    releaseProviderMaintenance()
    void import('../workspaces/removal/worktree-trash')
      .then(async ({ collectWorktreeTrashSweepRoots, sweepStaleWorktreeTrash }) =>
        sweepStaleWorktreeTrash(
          await collectWorktreeTrashSweepRoots(store.getRepos(), store.getSettings(), {
            signal: worktreeRemovalLifetime.signal
          }),
          { signal: worktreeRemovalLifetime.signal }
        )
      )
      .catch((error) => {
        console.warn('[worktrees] Failed to sweep leftover worktree directories:', error)
      })
    worktreeRemovalLifetime.resume(() =>
      runtime.parts.workspaces.finishInterruptedWorktreeRemovals()
    )
  })
  afterFirstWindow(() => {
    void store.parts.metadata.gcStaleWorktreeMeta().catch((error) => {
      console.warn('[worktrees] Failed to collect stale worktree metadata:', error)
    })
  })
  // Defer noncritical plugin-file refresh past first paint.
  afterFirstWindow(() => {
    void import('../opencode/status-hooks/opencode-status-plugin-startup-refresh')
      .then(({ refreshInstalledOpenCodeStatusPlugins }) =>
        afterAgentHookDecision(store, refreshInstalledOpenCodeStatusPlugins)
      )
      .catch((error) => console.warn('[opencode] Failed to refresh status plugins:', error))
  })
  if (process.platform === 'win32') {
    afterFirstWindow(() => {
      void import('../telemetry/wsl-usage-reporter')
        .then(({ WslUsageReporter }) => new WslUsageReporter(store, paths.userData).start())
        .catch((error) => console.warn('[telemetry] Failed to start WSL usage reporter:', error))
    })
  }
  // Suspended permission probes left by older builds hold LaunchServices slots until every app launch hangs.
  if (process.platform === 'darwin') {
    afterFirstWindow(() => {
      void import('../computer/macos-permissions/macos-permission-status-leftover-reap')
        .then(({ reapLeftoverMacOSPermissionStatusHelpers }) =>
          reapLeftoverMacOSPermissionStatusHelpers()
        )
        .catch((error) => console.warn('[permissions] Failed to reap leftover helpers:', error))
    })
  }
  afterFirstWindow(() => {
    void import('../orcad/artifact-slots/orcad-artifact-cache-retention')
      .then(({ pruneDesktopOrcadArtifactCache }) => pruneDesktopOrcadArtifactCache(paths.userData))
      .catch((error) => {
        console.warn('[orcad-artifacts] Failed to bound the slot cache:', error)
      })
  })
  // The startup pass ran before browser sessions and any window existed, so `browser-cookies` paused.
  if (wslHostsServing()) {
    afterFirstWindow(() => {
      void hasWslMoveJournalFiles(paths.userData)
        .then((hasFiles) =>
          hasFiles
            ? import('../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite').then(
                ({ runGatedWslMoveDesktopRewritePass }) =>
                  runGatedWslMoveDesktopRewritePass({ userDataPath: paths.userData })
              )
            : undefined
        )
        .catch((error) => console.warn('[wsl-move] Failed to run deferred desktop rewrite:', error))
    })
  }
}

export function startDeferredProviderSync(
  providerMaintenanceReady: Promise<void>,
  deps: {
    store: Store
    paths: { home: string }
    native: { isQuitting(): boolean }
    registerCleanup: (cleanup: () => void) => void
  }
): void {
  const { store, paths, native, registerCleanup } = deps
  void providerMaintenanceReady.then(async () => {
    const [
      { startCodexStateDbBackfillRecoveryInBackground },
      { getOrcaManagedCodexHomePath },
      { startMcpAgentFileSync }
    ] = await Promise.all([
      import('../codex/history/index/codex-state-db-backfill-recovery'),
      import('../codex/configuration/homes/codex-home-paths'),
      import('../mcp-servers/agent-files/mcp-agent-file-sync')
    ])
    startCodexStateDbBackfillRecoveryInBackground(getOrcaManagedCodexHomePath())
    registerCleanup(startMcpAgentFileSync())
  })
  if (process.platform === 'linux') {
    void providerMaintenanceReady
      .then(() => (native.isQuitting() ? null : import('../theme/external-palette-watcher')))
      .then((mod) => {
        if (mod && !native.isQuitting()) {
          const { dispose } = mod.startLinuxExternalPaletteWatcher(store, { home: paths.home })
          registerCleanup(dispose)
        }
      })
  }
}
