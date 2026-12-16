import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import {
  isCatalogBroadcast,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import {
  setFullWindowBroadcaster,
  setFullWindowLiveChecker
} from '../host/full-window-broadcast-port'
import type { IpcHandleRegistrar, registerLazyIpcHandleGroup } from '../ipc/lazy-ipc-handle-group'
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
    await import('../startup/shell-environment/windows-shell-path-hydration')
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
  registrar: IpcHandleRegistrar
  store: Store
  runtime: OrcaRuntimeService
  hasLiveDesktopRenderer: () => boolean
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
}): () => void {
  const { registrar, store, runtime, hasLiveDesktopRenderer, hostSend } = options
  installProjectRuntimeGitRouter(store)
  setFullWindowLiveChecker(hasLiveDesktopRenderer)
  setFullWindowBroadcaster((_fallback, channel, ...args) => {
    if (!isCatalogBroadcast(channel)) {
      return 0
    }
    void hostSend(null, channel, args)
    return hasLiveDesktopRenderer() ? 1 : 0
  })
  runtime.setCatalogDesktopSink({ reposChanged: () => void hostSend(null, 'repos:changed', []) })
  registerCatalogHandlers(null, store, runtime, registrar, (channels, load) =>
    registerLazyBackendIpcGroup(registrar, channels, load)
  )
  return () => {
    runtime.setCatalogDesktopSink(null)
    setFullWindowBroadcaster(null)
    setFullWindowLiveChecker(null)
  }
}

const PROJECT_HOST_SETUP_CHANNELS = [
  'projectHostSetups:create',
  'projectHostSetups:update',
  'projectHostSetups:delete',
  'projectHostSetups:setupExistingFolder',
  'projectHostSetups:findExistingCheckouts'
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
  const metadata = {
    enqueueRepositoryMetadata: (
      repos: Parameters<typeof runtime.repositoryForkBackfill.enqueue>[0]
    ) => void runtime.repositoryForkBackfill.enqueue(repos),
    resolveRepositoryMetadata: (
      repo: Parameters<typeof runtime.repositoryForkBackfill.resolve>[0]
    ) => runtime.repositoryForkBackfill.resolve(repo)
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
  registerLazy(REPO_CLONE_CHANNELS, async (ipc) => {
    const { registerRepoCloneHandlers } = await import('../ipc/repos/repo-clone-lifecycle')
    registerRepoCloneHandlers(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(BASE_REF_QUERY_CHANNELS, async (ipc) => {
    const { registerBaseRefQueryHandlers } = await import('../ipc/repos/base-ref-query-handlers')
    registerBaseRefQueryHandlers(store, ipc, broadcastWhenWslDistroRunning)
  })
}
