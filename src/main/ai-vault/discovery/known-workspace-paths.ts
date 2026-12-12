import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import type { ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'

/** The persisted registrations a host answers from without scanning Git. */
export type KnownWorkspaceStore = {
  getRepos(): readonly Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>[]
  getProjectHostSetups?: () => readonly Pick<ProjectHostSetup, 'path' | 'hostId'>[]
  getAllWorktreeMeta(): Record<string, WorktreeMeta>
  getAllWorktreeMetaForHost?: (executionHostId: ExecutionHostId) => Record<string, WorktreeMeta>
}

/** Every checkout, worktree and folder workspace registered for this computer. */
export function knownLocalWorkspacePaths(store: KnownWorkspaceStore): string[] {
  const paths = new Map<string, string>()
  const add = (path: string | null | undefined): void => {
    if (path && isRuntimePathAbsolute(path)) {
      paths.set(normalizeRuntimePathForComparison(path), path)
    }
  }
  // The store also lists other hosts' paths, which name nothing on this one.
  for (const repo of store.getRepos()) {
    if (getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      add(repo.path)
    }
  }
  for (const setup of store.getProjectHostSetups?.() ?? []) {
    if (normalizeExecutionHostId(setup.hostId) === LOCAL_EXECUTION_HOST_ID) {
      add(setup.path)
    }
  }
  const worktrees = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)
  for (const [worktreeId, meta] of Object.entries(worktrees)) {
    add(splitWorktreeIdForFilesystem(worktreeId)?.worktreePath)
    // Agents start at the task folder root when a workspace has one.
    add(meta.taskFolderRoot)
  }
  return [...paths.values()]
}
