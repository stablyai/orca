import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { normalizeClaudeAccountBinding } from '../../../../../../shared/agent-accounts/claude/claude-account-binding'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  localClaudeWorktree,
  type ClaudeWorktrees
} from '@/lib/agent-session/accounts/claude/claude-local-worktree'

/** A place whose default Claude account a chat of this workspace reads, as the host reads it. */
export type ClaudeAccountDefaultScope =
  | { kind: 'folder'; folderWorkspaceId: string; name: string; accountId: string | null }
  | { kind: 'worktree'; worktreeId: string; name: string; accountId: string | null }
  | { kind: 'project'; repoId: string; name: string; accountId: string | null }
  | { kind: 'group'; groupId: string; name: string; accountId: string | null }

type HostFields = 'connectionId' | 'executionHostId'
type ScopeGroup = Pick<ProjectGroup, 'id' | 'name' | 'parentGroupId' | 'claudeAccount' | HostFields>

type ScopeState = {
  repos: readonly Pick<
    Repo,
    'id' | 'displayName' | 'claudeAccount' | 'projectGroupId' | HostFields
  >[]
  projectGroups: readonly ScopeGroup[]
  folderWorkspaces?: readonly Pick<
    FolderWorkspace,
    'id' | 'name' | 'claudeAccount' | 'projectGroupId' | HostFields
  >[]
  worktreesByRepo?: ClaudeWorktrees
}

function boundAccountId(value: unknown): string | null {
  return normalizeClaudeAccountBinding(value)?.accountId ?? null
}

/** The group a default for `groupId` belongs in: the nearest one that names an account (the one
 *  this workspace inherits today), else `groupId` itself. */
function groupScope(
  groups: readonly ScopeGroup[],
  groupId: string | null | undefined
): ClaudeAccountDefaultScope | null {
  const local = new Map(
    groups.filter((group) => getRepoExecutionHostId(group) === 'local').map((g) => [g.id, g])
  )
  const direct = groupId ? local.get(groupId) : undefined
  if (!direct) {
    return null
  }
  const seen = new Set<string>()
  // Why the seen set: a corrupt parent chain must not loop forever.
  for (let group: ScopeGroup | undefined = direct; group && !seen.has(group.id);) {
    seen.add(group.id)
    const accountId = boundAccountId(group.claudeAccount)
    if (accountId) {
      return { kind: 'group', groupId: group.id, name: group.name, accountId }
    }
    group = group.parentGroupId ? local.get(group.parentGroupId) : undefined
  }
  return { kind: 'group', groupId: direct.id, name: direct.name, accountId: null }
}

/** The defaults a chat of this workspace on this computer can change, nearest first. */
export function claudeAccountDefaultScopes(
  state: ScopeState,
  workspaceId: string
): ClaudeAccountDefaultScope[] {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = (selectFolderWorkspaces(state) ?? []).find(
      (candidate) =>
        candidate.id === scope.folderWorkspaceId && getRepoExecutionHostId(candidate) === 'local'
    )
    if (!folder) {
      return []
    }
    const own: ClaudeAccountDefaultScope = {
      kind: 'folder',
      folderWorkspaceId: folder.id,
      name: folder.name,
      accountId: boundAccountId(folder.claudeAccount)
    }
    if (own.accountId) {
      return [own]
    }
    const group = groupScope(state.projectGroups, folder.projectGroupId)
    return group?.accountId ? [group, own] : [own, ...(group ? [group] : [])]
  }
  const repoId = splitWorktreeId(
    scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  )?.repoId
  const repo = state.repos.find(
    (candidate) => candidate.id === repoId && getRepoExecutionHostId(candidate) === 'local'
  )
  if (!repo || repo.connectionId) {
    return []
  }
  const worktree = localClaudeWorktree(selectWorktreesByRepo(state), workspaceId)
  const ownWorktree: ClaudeAccountDefaultScope | null = worktree
    ? {
        kind: 'worktree',
        worktreeId: worktree.id,
        name: worktree.displayName,
        accountId: boundAccountId(worktree.claudeAccount)
      }
    : null
  if (ownWorktree?.accountId) {
    return [ownWorktree]
  }
  const project: ClaudeAccountDefaultScope = {
    kind: 'project',
    repoId: repo.id,
    name: repo.displayName,
    accountId: boundAccountId(repo.claudeAccount)
  }
  if (project.accountId) {
    return ownWorktree ? [ownWorktree, project] : [project]
  }
  const group = groupScope(state.projectGroups, repo.projectGroupId)
  if (!group) {
    return ownWorktree ? [ownWorktree, project] : [project]
  }
  return group.accountId
    ? ownWorktree
      ? [ownWorktree, group, project]
      : [group, project]
    : ownWorktree
      ? [ownWorktree, project, group]
      : [project, group]
}
