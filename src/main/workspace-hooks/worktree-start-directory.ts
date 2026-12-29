import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { normalizeOrcaWorktreeStartDir } from '#shared/workspace-setup/orca-yaml'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { guardWslUncPathAccess } from '../wsl/filesystem/wsl-unc-access-gate'
import { realpathAcrossWslDriveMount, windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { readHooksFileAsync } from './hooks'

export type WorktreeStartDirectoryStore = {
  getRepos(): readonly Repo[]
  peekWorktreeMetaForHost?: (
    worktreeId: string,
    executionHostId: ExecutionHostId
  ) => WorktreeMeta | undefined
}

async function resolveExistingContainedDirectory(
  rootPath: string,
  relativePath: string | undefined
): Promise<string | undefined> {
  if (!relativePath) {
    return undefined
  }
  try {
    const targetPath = join(rootPath, ...relativePath.split('/'))
    if (!(await stat(windowsFsPath(targetPath))).isDirectory()) {
      return undefined
    }
    const [realRoot, realTarget] = await Promise.all([
      realpathAcrossWslDriveMount(rootPath),
      realpathAcrossWslDriveMount(targetPath)
    ])
    return isPathInsideOrEqual(realRoot, realTarget) ? targetPath : undefined
  } catch {
    return undefined
  }
}

/** Reads the worktree's own `orca.yaml`; missing, invalid or escaping defaults resolve to none. */
export async function resolveWorktreeStartDirectory(
  rootPath: string,
  options: { wake?: boolean } = {}
): Promise<string | undefined> {
  try {
    return await guardWslUncPathAccess(
      rootPath,
      async () => {
        const hooks = (await readHooksFileAsync(rootPath)).hooks
        const startDir = normalizeOrcaWorktreeStartDir(hooks?.worktree?.startDir)
        return resolveExistingContainedDirectory(rootPath, startDir)
      },
      { wake: options.wake === true }
    )
  } catch {
    return undefined
  }
}

export async function resolveWorktreeStartDirectoryForId(
  store: WorktreeStartDirectoryStore | null | undefined,
  worktreeId: string | undefined,
  options: { connectionId?: string | null; hostId?: ExecutionHostId; wake?: boolean } = {}
): Promise<string | undefined> {
  if (!store || !worktreeId || options.connectionId) {
    return undefined
  }
  const hostId = options.hostId ?? LOCAL_EXECUTION_HOST_ID
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const physicalId = physicalWorkspaceOf(worktreeId)
  const parsed = splitWorktreeIdForFilesystem(physicalId)
  if (!parsed?.worktreePath) {
    return undefined
  }
  const repo = store
    .getRepos()
    .find(
      (candidate) => candidate.id === parsed.repoId && getRepoExecutionHostId(candidate) === hostId
    )
  if (!repo || isFolderRepo(repo)) {
    return undefined
  }
  const meta = store.peekWorktreeMetaForHost?.(physicalId, hostId)
  if (meta?.taskFolderRoot && meta.taskFolderRoot !== parsed.worktreePath) {
    return undefined
  }
  return resolveWorktreeStartDirectory(parsed.worktreePath, options)
}
