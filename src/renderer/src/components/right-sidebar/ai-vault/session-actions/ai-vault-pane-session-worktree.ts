import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { getAiVaultResumeWorkspaceExecutionHostId } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-target'
import { aiVaultWorkspaceScopeRoot } from '../../../../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import {
  aiVaultWorktreeCompactPath,
  type AiVaultSessionWorktreeInfo
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isRuntimePathAbsolute } from '../../../../../../shared/file-access/cross-platform-path'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { ExactPaneMatch } from './ai-vault-original-pane-index'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AiVaultSessionResumeTargetState } from './ai-vault-session-resume'

type Candidate = { hostId: ExecutionHostId; info: AiVaultSessionWorktreeInfo }

export function createPaneAwareWorktreeResolver({
  worktrees,
  repos,
  resumeTargetState,
  resolveSessionWorktree
}: {
  worktrees: readonly Worktree[]
  repos: readonly Repo[]
  resumeTargetState: Pick<AiVaultSessionResumeTargetState, 'folderWorkspaces' | 'projectGroups'>
  resolveSessionWorktree: (session: AiVaultSession) => AiVaultSessionWorktreeInfo | null
}) {
  const { folderWorkspaces, projectGroups } = resumeTargetState
  const byId = new Map<string, Candidate>()
  // Resume consumes bare IDs. Even an archived duplicate can win its first catalog lookup.
  const seen = new Set<string>()
  function add(worktree: Worktree, hostId: ExecutionHostId | null): void {
    const { id } = worktree
    if (seen.has(id)) {
      byId.delete(id)
      return
    }
    seen.add(id)
    if (worktree.isArchived || !hostId) {
      return
    }
    const path = aiVaultWorkspaceScopeRoot(worktree)
    if (!path.trim() || !isRuntimePathAbsolute(path.trim())) {
      return
    }
    byId.set(id, {
      hostId,
      info: {
        status: 'active',
        label: worktree.displayName || aiVaultWorktreeCompactPath(path),
        path,
        worktreeId: id
      }
    })
  }

  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  for (const worktree of worktrees) {
    const repo = repoById.get(worktree.repoId)
    add(
      worktree,
      normalizeExecutionHostId(worktree.hostId) ??
        (repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID)
    )
  }
  for (const folder of folderWorkspaces) {
    const hostId = getAiVaultResumeWorkspaceExecutionHostId(
      { folderWorkspaces: [folder], projectGroups, repos, findWorktree: () => undefined },
      folderWorkspaceKey(folder.id)
    )
    add(folderWorkspaceToWorktree(folder), hostId)
  }

  return (
    session: AiVaultSession,
    getExactPaneMatches?: (session: AiVaultSession) => readonly ExactPaneMatch[]
  ): AiVaultSessionWorktreeInfo | null => {
    if (session.structuredSession?.workspaceId || !getExactPaneMatches) {
      return resolveSessionWorktree(session)
    }
    const sessionHostId = normalizeExecutionHostId(session.executionHostId)
    let owner: Candidate | undefined
    for (const { worktreeId, hostId } of getExactPaneMatches(session)) {
      const candidate = byId.get(worktreeId)
      if (
        !candidate ||
        (hostId && hostId !== candidate.hostId) ||
        (sessionHostId && sessionHostId !== candidate.hostId)
      ) {
        continue
      }
      if (owner && owner !== candidate) {
        return resolveSessionWorktree(session)
      }
      owner = candidate
    }
    return owner?.info ?? resolveSessionWorktree(session)
  }
}
