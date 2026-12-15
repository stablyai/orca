import type { BroadcastableWindow } from '../../host/full-window-broadcast-port'
import type { Store } from '../../persistence/loading-store/store'
import type { registerLazyIpcHandleGroup, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerRepoCatalogHandlers } from './repo-catalog-handlers'
import { registerProjectWorkspaceHandlers } from './project-workspace-handlers'
import { registerProjectGroupHandlers } from './project-group-handlers'
import { registerFolderWorkspaceHandlers } from './folder-workspace-handlers'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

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
const REPO_CLONE_CHANNELS = ['repos:cloneAbort', 'repos:checkCloneTarget', 'repos:clone'] as const
const BASE_REF_QUERY_CHANNELS = [
  'repos:getBaseRefDefault',
  'repos:searchBaseRefs',
  'repos:searchBaseRefDetails'
] as const

export function registerCatalogHandlers(
  mainWindow: BroadcastableWindow | null,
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
    const { registerProjectHostSetupHandlers } = await import('./project-host-setup-handlers')
    registerProjectHostSetupHandlers(mainWindow, store, metadata, ipc)
  })
  registerLazy(REPO_CREATION_CHANNELS, async (ipc) => {
    const { registerRepoCreationHandlers } = await import('./repo-creation-handlers')
    registerRepoCreationHandlers(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(NESTED_REPO_IMPORT_CHANNELS, async (ipc) => {
    const { registerNestedRepoImportHandler } = await import('./nested-repo-import-handler')
    registerNestedRepoImportHandler(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(REPO_UPDATE_CHANNELS, async (ipc) => {
    const { registerRepoUpdateHandler } = await import('./repo-update-handler')
    registerRepoUpdateHandler(mainWindow, store, ipc)
  })
  registerLazy(SPARSE_PRESET_CHANNELS, async (ipc) => {
    const { registerSparsePresetHandlers } = await import('./sparse-preset-handlers')
    registerSparsePresetHandlers(mainWindow, store, ipc)
  })
  registerLazy(REPO_CLONE_CHANNELS, async (ipc) => {
    const { registerRepoCloneHandlers } = await import('./repo-clone-lifecycle')
    registerRepoCloneHandlers(mainWindow, store, metadata.enqueueRepositoryMetadata, ipc)
  })
  registerLazy(BASE_REF_QUERY_CHANNELS, async (ipc) => {
    const { registerBaseRefQueryHandlers } = await import('./base-ref-query-handlers')
    registerBaseRefQueryHandlers(store, ipc, broadcastWhenWslDistroRunning)
  })
}
