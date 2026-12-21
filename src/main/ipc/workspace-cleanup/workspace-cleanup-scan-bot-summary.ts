import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceCleanupCandidate } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { CrossStoreWorkspaceLineage } from '../../../shared/worktree/lineage-types'

export function toManualCleanupSummary(
  repo: Repo,
  src: Pick<
    WorkspaceCleanupCandidate,
    'worktreeId' | 'path' | 'displayName' | 'branch' | 'lastActivityAt'
  > & { isMainWorktree: boolean; isPinned: boolean; isArchived: boolean; createdAt?: number },
  crossStoreLineage: Readonly<Record<string, CrossStoreWorkspaceLineage>>
): RuntimeWorktreePsSummary {
  const isFolder = isFolderRepo(repo)
  const branch =
    isFolder || !src.branch || src.branch === 'HEAD'
      ? ''
      : src.branch.startsWith('refs/heads/')
        ? src.branch
        : `refs/heads/${src.branch}`
  const crossStoreParent = crossStoreLineage[worktreeWorkspaceKey(src.worktreeId)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual scans supply the exact worktree fields consumed by bot-hold evaluators.
  return {
    ...src,
    workspaceKind: isFolder ? 'folder-workspace' : 'git',
    repoId: repo.id,
    hostId: LOCAL_EXECUTION_HOST_ID,
    branch,
    isActive: false,
    ...(crossStoreParent ? { crossStoreParent } : {}),
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
}
