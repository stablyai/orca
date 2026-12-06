import path from 'node:path'
import { app } from 'electron'
import {
  isRepoOnCatalogHost,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaKnownRepo } from '../../ai-memory/ai-memory-service'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { AI_MEMORY_IPC_CHANNELS } from './ai-memory-channels'

const isLocalHost = (executionHostId: string | null | undefined): boolean =>
  executionHostId == null || parseExecutionHostId(executionHostId)?.kind === 'local'

function collectLocalKnownRepos(store: Store): OrcaKnownRepo[] {
  const groups = new Map((store.getProjectGroups?.() ?? []).map((g) => [g.id, g.name]))
  const repos = store
    .getRepos()
    .filter(isRepoOnCatalogHost)
    .map((repo) => ({
      id: repo.id,
      name: repo.displayName,
      path: repo.path,
      isFolderWorkspace: repo.kind === 'folder',
      projectGroupId: repo.projectGroupId ?? null,
      projectGroupName: repo.projectGroupId ? (groups.get(repo.projectGroupId) ?? null) : null
    }))
  const folderWorkspaces = store
    .getFolderWorkspaces()
    .filter((folder) => !folder.connectionId && isLocalHost(folder.executionHostId))
    .map((folder) => ({
      id: folder.id,
      name: path.basename(folder.folderPath) || folder.id,
      path: folder.folderPath,
      isFolderWorkspace: true,
      projectGroupId: folder.projectGroupId ?? null,
      projectGroupName: folder.projectGroupId ? (groups.get(folder.projectGroupId) ?? null) : null
    }))
  return [...repos, ...folderWorkspaces]
}

export function registerLazyAiMemoryHandlers(store: Store): void {
  registerLazyIpcHandleGroup(AI_MEMORY_IPC_CHANNELS, async (ipc) => {
    const { registerAiMemoryHandlers } = await import('./ai-memory-handlers')
    registerAiMemoryHandlers(
      {
        getUserDataPath: () => app.getPath('userData'),
        getKnownRepos: () => collectLocalKnownRepos(store)
      },
      ipc
    )
  })
}
