import { visibleRepos } from '../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { registerWorktreeIpc } from '../ipc/worktrees'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import { createWorktreeRemovalRegistry } from '../workspaces/removal/execution/worktree-removal-coordinator'
import { registerSparseCheckoutCacheInvalidation } from '../workspaces/catalog/register-sparse-checkout-cache-invalidation'
import { setWorktreeCatalogRemoteClientNotifier } from '../workspaces/catalog/watched-worktree-catalog-notification'
import { setWslStoppedWorktreeRescanNotifier } from '../ipc/worktrees/listing/wsl-stopped-worktree-listing'
import { runWorktreeChangeInvalidators } from '../workspaces/catalog/worktree-change-invalidators'
import { installFirstWorkAttemptNotifier } from '../agent-hooks/first-work/first-work-rename-attempts'
import {
  WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS,
  WORKTREE_HANDLER_CHANNELS
} from '#shared/backend/backend-worktree-ipc-channels'
import { registerWorkspaceCleanupHandlers } from '../ipc/workspace-cleanup/workspace-cleanup'
import { installBackendWorktreeWatchers } from './backend-worktree-watchers'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { resolveBackendSenderWindow, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import {
  isCatalogBroadcast,
  type BackendCoreIpcHostSendChannel
} from '#shared/backend/backend-runtime-contract'
import {
  setFullWindowBroadcaster,
  setFullWindowLiveChecker,
  setFullWindowVisibilityChecker
} from '../host/full-window-broadcast-port'
import type { IpcHandleRegistrar, registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'
import { broadcastWhenWslDistroRunning } from '../ipc/preflight/preflight-wsl-refusal-retry'
import { registerRepoCatalogHandlers } from '../ipc/repos/repo-catalog-handlers'
import { registerProjectWorkspaceHandlers } from '../ipc/repos/project-workspace-handlers'
import { registerProjectGroupHandlers } from '../ipc/repos/project-group-handlers'
import { registerFolderWorkspaceHandlers } from '../ipc/repos/folder-workspace-handlers'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { configureWindowsHostGitEnvironmentReadiness } from '../git/command-runner/host-routing/windows-host-git-environment'
import { installProjectRuntimeGitRouter } from '../workspaces/execution-host/project-runtime-git-router'

export async function installBackendWindowsGitEnvironment(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>,
  isPackaged: boolean
): Promise<() => void> {
  const { createWindowsShellPathHydration } =
    await import('../shell-environment/windows-shell-path-hydration')
  const hydration = createWindowsShellPathHydration()
  const apply = (settings: ReturnType<Store['getSettings']>): void => {
    const { terminalWindowsShell: shell, terminalWindowsPowerShellImplementation: ps } = settings
    if (isPackaged) {
      void hydration.hydrate(shell, ps)
    } else {
      hydration.configure(shell, ps)
    }
  }
  apply(store.getSettings())
  configureWindowsHostGitEnvironmentReadiness(hydration.whenReady)
  const unsubscribe = store.onSettingsChanged((updates, settings) => {
    if ('terminalWindowsShell' in updates || 'terminalWindowsPowerShellImplementation' in updates) {
      apply(settings)
    }
  })
  return () => {
    unsubscribe()
    configureWindowsHostGitEnvironmentReadiness(null)
  }
}

export function registerBackendCatalogIpcHandlers(options: {
  registrar: AgentHookIpcRegistrar
  userDataPath: string
  store: Store
  runtime: OrcaRuntimeService
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
}): () => Promise<void> {
  const { registrar, store, runtime, hostSend } = options
  let shutdown: Promise<void> | undefined
  let disposed = false
  let disposeWorkspaceSpace: (() => void) | undefined
  const reconcile = async () => {
    for (const repo of visibleRepos(store, () => options.userDataPath)) {
      if (shutdown) {
        return
      }
      if (getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
        await hostSend(null, 'worktrees:changed', [{ repoId: repo.id }])
      }
    }
  }
  const rewatchMountedPaths = (paths: ReadonlySet<string>): void => {
    void import('../ipc/filesystem/watchers/filesystem-watcher-local-subscription')
      .then(({ rewatchLocalRoot }) => Promise.all([...paths].map(rewatchLocalRoot)))
      .catch((error) => console.warn('[worktrees] Remount rewatch failed', error))
  }
  const watchers = installBackendWorktreeWatchers(store, reconcile, registrar, rewatchMountedPaths)
  const hasLiveDesktopRenderer = watchers.hasLiveWindow
  installProjectRuntimeGitRouter(store)
  setFullWindowLiveChecker(hasLiveDesktopRenderer)
  setFullWindowVisibilityChecker(watchers.anyWindowVisible)
  setFullWindowBroadcaster((_fallback, channel, ...args) => {
    if (!isCatalogBroadcast(channel)) {
      return 0
    }
    void hostSend(null, channel, args)
    return hasLiveDesktopRenderer() ? 1 : 0
  })
  runtime.parts.events.workspaceChanges.setDesktopSink({
    reposChanged: () => void hostSend(null, 'repos:changed', []),
    worktreesChanged(repoId, renamed, opts) {
      if (opts?.invalidateGitScans !== false) {
        runWorktreeChangeInvalidators(repoId)
      }
      void hostSend(null, 'worktrees:changed', [renamed ? { repoId, renamed } : { repoId }])
    },
    workspaceMetadataSet: (set) => void hostSend(null, 'worktrees:metadataSet', [set]),
    workspaceCleanupRunFinished: (run) =>
      void hostSend(null, 'workspaceCleanup:runFinished', [run]),
    codexHistorySizeChanged: () =>
      void hostSend(null, 'workspaceCleanup:codexHistorySizeChanged', [])
  })
  setWorktreeCatalogRemoteClientNotifier({
    workspaceChanges: runtime.parts.events.workspaceChanges,
    projects: runtime.parts.projects
  })
  const stopSparse = registerSparseCheckoutCacheInvalidation(null, store)
  registerWorktreeIpc(
    {
      mainWindow: null,
      store,
      runtime,
      detectedWorktreeCancellations: createSenderScopedRequestCancellations(),
      worktreeRemovalsInFlight: createWorktreeRemovalRegistry()
    },
    registrar,
    (channels, load) => registerLazyBackendIpcGroup(registrar, channels, load),
    async () => ({
      resolveSenderWindow: resolveBackendSenderWindow,
      ownerOf: (workspace) => runtime.parts.window.windowOwnership.ownerOf(workspace),
      sendToSenderWindow(sender, channel, payload) {
        if (!sender.isDestroyed()) {
          sender.send(channel, payload)
        }
      },
      getUserDataPath: () => options.userDataPath
    })
  )
  registerCatalogHandlers(
    null,
    store,
    runtime,
    registrar,
    (channels, load) => registerLazyBackendIpcGroup(registrar, channels, load),
    broadcastWhenWslDistroRunning
  )
  const disposeWorkspaceCleanup = registerWorkspaceCleanupHandlers(
    store,
    () => runtime.parts.orchestration.getExistingOrchestrationDb(),
    runtime,
    registrar
  )
  registerLazyBackendIpcGroup(registrar, WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS, async (ipc) => {
    const { registerWorkspaceSpaceHandlers } =
      await import('../ipc/workspace-space/workspace-space')
    const dispose = registerWorkspaceSpaceHandlers(store, ipc)
    if (disposed) {
      dispose()
      throw new Error('Backend catalog IPC handlers disposed while loading workspace Space')
    }
    disposeWorkspaceSpace = dispose
  })
  return () => {
    if (shutdown) {
      return shutdown
    }
    disposed = true
    disposeWorkspaceCleanup()
    disposeWorkspaceSpace?.()
    disposeWorkspaceSpace = undefined
    for (const channel of [
      ...WORKTREE_HANDLER_CHANNELS,
      ...WORKSPACE_SPACE_ANALYSIS_IPC_CHANNELS
    ]) {
      registrar.removeHandler?.(channel)
    }
    stopSparse()
    setWslStoppedWorktreeRescanNotifier(null)
    installFirstWorkAttemptNotifier(() => {})
    setWorktreeCatalogRemoteClientNotifier(null)
    runtime.parts.events.workspaceChanges.setDesktopSink(null)
    setFullWindowBroadcaster(null)
    setFullWindowLiveChecker(null)
    setFullWindowVisibilityChecker(null)
    shutdown = watchers.dispose()
    return shutdown
  }
}

const PROJECT_HOST_SETUP_CHANNELS = [
  'projectHostSetups:create',
  'projectHostSetups:update',
  'projectHostSetups:delete',
  'projectHostSetups:setupExistingFolder'
] as const
const REPO_CREATION_CHANNELS = [
  'repos:isGitAvailable',
  'repos:getDefaultCreateProjectParent',
  'repos:add',
  'repos:create'
] as const
const NESTED_REPO_IMPORT_CHANNELS = ['projectGroups:importNested'] as const
const REPO_UPDATE_CHANNELS = ['repos:update'] as const
const SPARSE_PRESET_CHANNELS = [
  'sparsePresets:list',
  'sparsePresets:save',
  'sparsePresets:remove'
] as const
const LOCAL_TASK_CHANNELS = [
  'localTasks:list',
  'localTasks:create',
  'localTasks:update',
  'localTasks:delete'
] as const
const REPO_CLONE_CHANNELS = ['repos:cloneAbort', 'repos:checkCloneTarget', 'repos:clone'] as const
const BASE_REF_QUERY_CHANNELS = [
  'repos:getBaseRefDefault',
  'repos:searchBaseRefs',
  'repos:searchBaseRefDetails'
] as const

export function registerCatalogHandlers(
  mainWindow: Parameters<typeof registerRepoCatalogHandlers>[0],
  store: Store,
  runtime: OrcaRuntimeService,
  registrar: IpcHandleRegistrar,
  registerLazy: typeof registerLazyIpcHandleGroup,
  broadcastWhenWslDistroRunning?: (distro: string, key: string) => void
): void {
  registerRepoCatalogHandlers(mainWindow, store, runtime, registrar)
  registerProjectWorkspaceHandlers(mainWindow, store, registrar)
  const { repositories } = runtime.parts.projects
  const metadata = {
    enqueueRepositoryMetadata: (repos: Parameters<typeof repositories.forkBackfill.enqueue>[0]) =>
      void repositories.forkBackfill.enqueue(repos),
    resolveRepositoryMetadata: (repo: Parameters<typeof repositories.forkBackfill.resolve>[0]) =>
      repositories.forkBackfill.resolve(repo),
    proveOriginIsNotFork: (
      ...args: Parameters<typeof repositories.forkBackfill.proveOriginIsNotFork>
    ) => repositories.forkBackfill.proveOriginIsNotFork(...args)
  }
  registerProjectGroupHandlers(mainWindow, store, runtime, registrar)
  registerFolderWorkspaceHandlers(mainWindow, store, runtime, registrar)
  registerLazy(PROJECT_HOST_SETUP_CHANNELS, async (ipc) => {
    const { registerProjectHostSetupHandlers } =
      await import('../ipc/repos/project-host-setup-handlers')
    registerProjectHostSetupHandlers(mainWindow, store, metadata, ipc)
  })
  registerLazy(REPO_CREATION_CHANNELS, async (ipc) => {
    const { registerRepoCreationHandlers } = await import('../ipc/repos/repo-creation-handlers')
    registerRepoCreationHandlers(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(NESTED_REPO_IMPORT_CHANNELS, async (ipc) => {
    const { registerNestedRepoImportHandler } =
      await import('../ipc/repos/nested-repo-import-handler')
    registerNestedRepoImportHandler(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(REPO_UPDATE_CHANNELS, async (ipc) => {
    const { registerRepoUpdateHandler } = await import('../ipc/repos/repo-update-handler')
    registerRepoUpdateHandler(mainWindow, store, ipc)
  })
  registerLazy(SPARSE_PRESET_CHANNELS, async (ipc) => {
    const { registerSparsePresetHandlers } = await import('../ipc/repos/sparse-preset-handlers')
    registerSparsePresetHandlers(mainWindow, store, ipc)
  })
  registerLazy(LOCAL_TASK_CHANNELS, async (ipc) => {
    const { registerLocalTaskHandlers } = await import('../ipc/repos/local-task-handlers')
    registerLocalTaskHandlers(store, ipc)
  })
  registerLazy(REPO_CLONE_CHANNELS, async (ipc) => {
    const { registerRepoCloneHandlers } = await import('../ipc/repos/repo-clone-lifecycle')
    registerRepoCloneHandlers(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(BASE_REF_QUERY_CHANNELS, async (ipc) => {
    const { registerBaseRefQueryHandlers } = await import('../ipc/repos/base-ref-query-handlers')
    registerBaseRefQueryHandlers(store, ipc, broadcastWhenWslDistroRunning)
  })
}
