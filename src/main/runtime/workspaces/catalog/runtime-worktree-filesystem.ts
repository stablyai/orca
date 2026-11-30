import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR } from '../../../../shared/worktree/id'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { getLocalWorktreePathAccess } from '../../../workspaces/removal/local-worktree-filesystem'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  getRuntimeFolderWorkspaceRootId,
  mergeRuntimeFolderWorkspace
} from './runtime-folder-workspace'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isWslMoveRepoBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { getIndexedFolderWorkspaceInstanceIds } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'

/** Callers hold a local removal route; an `ssh:` or `runtime:` host is refused before this. */
export async function isLocalRuntimeWorktreePathMissing(
  worktreePath: string,
  localWorktreeGitOptions: { wslDistro?: string } = {}
): Promise<boolean> {
  const access = getLocalWorktreePathAccess(localWorktreeGitOptions, worktreePath)
  return isWorktreePathMissing(worktreePath, access.statPath)
}

function getRuntimeFolderWorkspaceInstanceIdentity(repo: Repo, worktreeId: string): string {
  const prefix = `${getRuntimeFolderWorkspaceRootId(repo)}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
  return worktreeId.startsWith(prefix) ? worktreeId.slice(prefix.length) : randomUUID()
}

function runtimeFolderWorkspaceRows(
  store: Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getRepos' | 'setWorktreeMeta'>,
  repo: Repo,
  repoOwnerCount: number,
  stamp: boolean
): Worktree[] {
  const rootId = getRuntimeFolderWorkspaceRootId(repo)
  const allMeta = store.getAllWorktreeMeta()
  const expectedHostId = getRepoExecutionHostId(repo)
  // A project a WSL move is taking still lists, without stamping identities it lacks.
  const canWrite = stamp && !isWslMoveRepoBlocked(repo)
  const ids: string[] = [rootId]
  const indexed = getIndexedFolderWorkspaceInstanceIds(allMeta, rootId)
  if (indexed) {
    for (let i = 0; i < indexed.length; i += 1) {
      const worktreeId = indexed[i]
      if (repoOwnerCount === 1 || allMeta[worktreeId]?.hostId === expectedHostId) {
        ids.push(worktreeId)
      }
    }
  } else {
    const instancePrefix = `${rootId}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
    for (const worktreeId in allMeta) {
      if (
        worktreeId.startsWith(instancePrefix) &&
        Object.hasOwn(allMeta, worktreeId) &&
        (repoOwnerCount === 1 || allMeta[worktreeId]?.hostId === expectedHostId)
      ) {
        ids.push(worktreeId)
      }
    }
  }
  return ids.map((worktreeId) => {
    const existing = getRepoOwnedWorktreeMeta(repo, worktreeId, allMeta, repoOwnerCount)
    const meta: Partial<WorktreeMeta> = existing?.instanceId
      ? existing
      : canWrite && (existing || repoOwnerCount === 1)
        ? store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
            instanceId: getRuntimeFolderWorkspaceInstanceIdentity(repo, worktreeId),
            ...(existing ? {} : { displayName: repo.displayName, lastActivityAt: Date.now() })
          })
        : (existing ?? {})
    return {
      ...mergeRuntimeFolderWorkspace(repo, worktreeId, meta),
      hostId: repoOwnerCount === 1 ? (meta.hostId ?? expectedHostId) : expectedHostId
    }
  })
}

export function listRuntimeFolderWorkspaces(
  store: Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getRepos' | 'setWorktreeMeta'>,
  repo: Repo,
  repoOwnerCount = store.getRepos().filter((candidate) => candidate.id === repo.id).length
): Worktree[] {
  return runtimeFolderWorkspaceRows(store, repo, repoOwnerCount, true)
}

export function projectRuntimeFolderWorkspaces(
  store: Pick<RuntimeStore, 'getAllWorktreeMeta' | 'getRepos' | 'setWorktreeMeta'>,
  repo: Repo,
  repoOwnerCount: number
): Worktree[] {
  return runtimeFolderWorkspaceRows(store, repo, repoOwnerCount, false)
}

export async function runtimePathExists(pathValue: string): Promise<boolean> {
  try {
    await stat(pathValue)
    return true
  } catch (error) {
    if (isENOENT(error)) {
      return false
    }
    throw error
  }
}
