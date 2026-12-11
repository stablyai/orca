import { access, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { DesktopCore } from './desktop-core'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'
import type { StarNagService } from '../star-nag/service'
import type { WorkspaceCleanupRunner } from '../workspaces/cleanup/workspace-cleanup-runner'
import { registerWorkspaceCleanupRunnerLoader } from '../workspaces/cleanup/workspace-cleanup-runner-registry'
import { worktreeRemovalLifetime } from '../workspaces/removal/worktree-removal-lifetime'
import { wslHostsServing } from '../wsl/host-lifecycle/wsl-host-gate'

const STAR_NAG_IPC_CHANNELS = [
  'star-nag:dismiss',
  'star-nag:later',
  'star-nag:complete',
  'star-nag:disable',
  'star-nag:openWeb',
  'star-nag:starOrca',
  'star-nag:forceShow',
  'star-nag:agentValueMoment',
  'star-nag:showAgentValueMoment',
  'star-nag:onboardingCompleted'
] as const

// Headless serve has no first window; timer fallback must still sweep trash.
export const WORKTREE_TRASH_SWEEP_FALLBACK_MS = 15_000
const PLUGIN_GIT_TEMP_SWEEP_DELAY_MS = 30_000

async function hasStalePluginGitTempEntries(): Promise<boolean> {
  try {
    const entries = await readdir(tmpdir())
    return entries.some((name) => name.startsWith('orca-plugin-'))
  } catch {
    return false
  }
}

export function registerDeferredDesktopCoreServices(
  core: DesktopCore,
  runtime: OrcaRuntimeService,
  store: Store,
  isQuitting: () => boolean,
  providerMaintenanceReady: Promise<void>
): void {
  let cleanupRunnerPromise: Promise<WorkspaceCleanupRunner | null> | null = null
  const ensureCleanupRunner = () =>
    (cleanupRunnerPromise ??= import('../workspaces/cleanup/workspace-cleanup-runner-startup').then(
      ({ startWorkspaceCleanupRunner }) => startWorkspaceCleanupRunner(runtime, store)
    ))
  registerWorkspaceCleanupRunnerLoader(runtime, ensureCleanupRunner)

  let starNagPromise: Promise<StarNagService> | null = null
  const ensureStarNag = () =>
    (starNagPromise ??= import('../star-nag/service').then(({ StarNagService }) => {
      const starNag = new StarNagService(store, core.stats!)
      core.starNag = starNag
      starNag.start()
      return starNag
    }))
  registerLazyIpcHandleGroup(STAR_NAG_IPC_CHANNELS, async (ipc) => {
    const starNag = await ensureStarNag()
    starNag.registerIpcHandlers(ipc)
  })

  const startCleanupRunnerIfNeeded = (): Promise<void> => {
    if (store.getRepos().length === 0 && store.getFolderWorkspaces().length === 0) {
      const unsub = store.onStateWritten(() => {
        if (store.getRepos().length === 0 && store.getFolderWorkspaces().length === 0) {
          return
        }
        unsub()
        void ensureCleanupRunner().catch((error: unknown) =>
          console.warn('[workspace-cleanup] deferred startup failed:', error)
        )
      })
      return Promise.resolve()
    }
    return ensureCleanupRunner()
      .then(() => undefined)
      .catch((error: unknown) =>
        console.warn('[workspace-cleanup] deferred startup failed:', error)
      )
  }

  void providerMaintenanceReady.then(async () => {
    if (isQuitting()) {
      return
    }
    await Promise.all([
      startCleanupRunnerIfNeeded(),
      ensureStarNag().catch((error: unknown) =>
        console.warn('[star-nag] deferred startup failed:', error)
      )
    ])
    if (isQuitting()) {
      return
    }
    setTimeout(() => {
      if (isQuitting()) {
        return
      }
      void hasStalePluginGitTempEntries()
        .then((hasEntries) =>
          hasEntries
            ? import('../plugins/installation/plugin-git-temp-sweep').then(
                ({ sweepStalePluginGitTempDirs }) => sweepStalePluginGitTempDirs()
              )
            : undefined
        )
        .catch((error) =>
          console.warn('[plugins] failed to sweep stale plugin Git temp folders:', error)
        )
    }, PLUGIN_GIT_TEMP_SWEEP_DELAY_MS).unref?.()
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
    worktreeRemovalLifetime.resume(() => runtime.finishInterruptedWorktreeRemovals())
  })
  // Defer noncritical plugin-file refresh past first paint.
  afterFirstWindow(() => {
    void import('../opencode/status-hooks/opencode-status-plugin-startup-refresh')
      .then(({ refreshInstalledOpenCodeStatusPlugins }) =>
        refreshInstalledOpenCodeStatusPlugins(store.getSettings())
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
  if (process.platform === 'win32' && wslHostsServing()) {
    afterFirstWindow(() => {
      void import('../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite')
        .then(({ runGatedWslMoveDesktopRewritePass }) =>
          runGatedWslMoveDesktopRewritePass({ userDataPath: paths.userData })
        )
        .catch((error) => console.warn('[wsl-move] Failed to run deferred desktop rewrite:', error))
    })
  }
}

export function startDeferredCodexAndMcpMaintenance(
  providerMaintenanceReady: Promise<void>,
  registerCleanup: (cleanup: () => void) => void
): void {
  void providerMaintenanceReady.then(async () => {
    const { resolveOrcaManagedCodexHomePath } =
      await import('../codex/configuration/homes/codex-home-paths')
    const managedHomePath = resolveOrcaManagedCodexHomePath()
    const hasManagedHome = await access(managedHomePath)
      .then(() => true)
      .catch(() => false)
    if (!hasManagedHome) {
      return
    }
    const { startCodexStateDbBackfillRecoveryInBackground } =
      await import('../codex/history/index/codex-state-db-backfill-recovery')
    startCodexStateDbBackfillRecoveryInBackground(managedHomePath)
  })
  // Grok's, Cursor's and Droid's own MCP files follow the host list.
  void providerMaintenanceReady.then(async () => {
    const [{ mcpHostListFolder }, { onMcpHostListChanged }] = await Promise.all([
      import('../mcp-servers/mcp-host-list-folder'),
      import('../mcp-servers/mcp-host-list-changes')
    ])
    const startSync = (): void => {
      void import('../mcp-servers/agent-files/mcp-agent-file-sync').then(
        ({ startMcpAgentFileSync }) => {
          registerCleanup(startMcpAgentFileSync())
        }
      )
    }
    const hasMcpFolder = await access(mcpHostListFolder())
      .then(() => true)
      .catch(() => false)
    if (hasMcpFolder) {
      startSync()
      return
    }
    const unsub = onMcpHostListChanged(() => {
      unsub()
      startSync()
    })
    registerCleanup(unsub)
  })
}
