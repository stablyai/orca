import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { AiVaultMovedProjectFolder } from '../../../shared/ai-vault/resume/ai-vault-moved-project-folders'
import type { AiVaultPrepareSessionResumeResult } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { isConfirmedStaleFolderPathStatus } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { getRepoMainWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { Store } from '../../persistence/loading-store/store'
import { getResolvedFolderWorkspacePathStatus } from '../../project-groups/folder-workspace-path-status'

export type MovedProjectFolderStore = Pick<Store, 'getRepos'> &
  Partial<Pick<Store, 'getWorktreeMetaForHost'>>

// Why: a dead network share can hang a stat, and every local resume waits on these.
const OLD_FOLDER_CHECK_TIMEOUT_MS = 2000

async function isOldFolderGone(folderPath: string): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const status = await Promise.race([
    getResolvedFolderWorkspacePathStatus({ folderPath }, 'local'),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), OLD_FOLDER_CHECK_TIMEOUT_MS)
    })
  ])
  clearTimeout(timer)
  return status !== null && isConfirmedStaleFolderPathStatus(status)
}

async function findMovedProjectFolders(
  store: MovedProjectFolderStore
): Promise<AiVaultMovedProjectFolder[]> {
  const folders = await Promise.all(
    store
      .getRepos()
      .filter((repo) => isFolderRepo(repo) && isRepoOnCatalogHost(repo))
      .map(async (repo) => {
        const meta = store.getWorktreeMetaForHost?.(
          getRepoMainWorktreeId(repo),
          LOCAL_EXECUTION_HOST_ID
        )
        const gone = await Promise.all(
          (meta?.priorWorktreeIds ?? []).map(async (id) => {
            const folderPath = splitWorktreeIdForFilesystem(id)?.worktreePath
            if (!folderPath) {
              return []
            }
            return (await isOldFolderGone(folderPath)) ? [id] : []
          })
        )
        return { path: repo.path, priorWorktreeIds: gone.flat() }
      })
  )
  return folders.filter((folder) => folder.priorWorktreeIds.length > 0)
}

export async function withMovedProjectFolders(
  result: AiVaultPrepareSessionResumeResult,
  store: MovedProjectFolderStore
): Promise<AiVaultPrepareSessionResumeResult> {
  const movedProjectFolders = await findMovedProjectFolders(store)
  return movedProjectFolders.length > 0 ? { ...result, movedProjectFolders } : result
}
