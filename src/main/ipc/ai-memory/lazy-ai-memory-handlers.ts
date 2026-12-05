import path from 'node:path'
import { app } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaKnownRepo } from '../../ai-memory/ai-memory-service'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { AI_MEMORY_IPC_CHANNELS } from './ai-memory-channels'

function collectKnownRepos(store: Store): OrcaKnownRepo[] {
  const repos = store.getRepos().map((repo) => ({
    id: repo.id,
    name: repo.displayName,
    path: repo.path,
    isFolderWorkspace: false
  }))
  const folderWorkspaces = store.getFolderWorkspaces().map((folder) => ({
    id: folder.id,
    name: path.basename(folder.folderPath) || folder.id,
    path: folder.folderPath,
    isFolderWorkspace: true
  }))
  return [...repos, ...folderWorkspaces]
}

export function registerLazyAiMemoryHandlers(store: Store): void {
  registerLazyIpcHandleGroup(AI_MEMORY_IPC_CHANNELS, async (ipc) => {
    const { registerAiMemoryHandlers } = await import('./ai-memory-handlers')
    registerAiMemoryHandlers(
      {
        getUserDataPath: () => app.getPath('userData'),
        getKnownRepos: () => collectKnownRepos(store)
      },
      ipc
    )
  })
}
