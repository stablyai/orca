import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { claudeAccountBindingForWorkspace } from '../../../../../../shared/agent-accounts/claude/claude-workspace-account-binding'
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
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

/** Where a Claude chat's account comes from when it has none of its own. */
export type ClaudeChatDefaultAccount = {
  /** Null is System default. */
  accountId: string | null
  source:
    | { kind: 'folder'; folderName: string }
    | { kind: 'worktree'; worktreeName: string }
    | { kind: 'project' }
    | { kind: 'group'; groupName: string }
    | { kind: 'selection' }
}

type DefaultAccountState = {
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces?: readonly FolderWorkspace[]
  worktreesByRepo?: ClaudeWorktrees
  settings: Pick<
    GlobalSettings,
    'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'
  > | null
}

function repoIdOf(workspaceId: string): string | undefined {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return undefined
  }
  return splitWorktreeId(scope?.type === 'worktree' ? scope.worktreeId : workspaceId)?.repoId
}

/** The nearest group, from `groupId` up, that names an account itself. */
function bindingGroupName(groups: readonly ProjectGroup[], groupId: string | null | undefined) {
  const local = new Map(
    groups.filter((group) => getRepoExecutionHostId(group) === 'local').map((g) => [g.id, g])
  )
  const seen = new Set<string>()
  // Why the seen set: a corrupt parent chain must not loop forever.
  for (let id = groupId ?? null; id && !seen.has(id); id = local.get(id)?.parentGroupId ?? null) {
    seen.add(id)
    const group = local.get(id)
    if (group?.claudeAccount) {
      return group.name
    }
  }
  return null
}

/** The account the host gives a chat of this workspace on this computer, read as the host reads
 *  it (`claudeAccountBindingForWorkspace`), with the place it comes from. */
export function claudeChatDefaultAccount(
  state: DefaultAccountState,
  workspaceId: string
): ClaudeChatDefaultAccount {
  const localRepos = state.repos.filter((repo) => getRepoExecutionHostId(repo) === 'local')
  const folders = (selectFolderWorkspaces(state) ?? []).filter(
    (folder) => getRepoExecutionHostId(folder) === 'local'
  )
  const worktree = localClaudeWorktree(selectWorktreesByRepo(state), workspaceId)
  const binding = claudeAccountBindingForWorkspace(workspaceId, {
    getRepo: (repoId) => localRepos.find((repo) => repo.id === repoId),
    getFolderWorkspace: (id) => folders.find((folder) => folder.id === id),
    getWorktree: () => worktree,
    getProjectGroups: () => state.projectGroups
  })
  if (binding) {
    const scope = parseWorkspaceKey(workspaceId)
    if (scope?.type === 'folder') {
      const folder = folders.find((candidate) => candidate.id === scope.folderWorkspaceId)
      if (folder?.claudeAccount) {
        return { accountId: binding.accountId, source: { kind: 'folder', folderName: folder.name } }
      }
    }
    const repoId = repoIdOf(workspaceId)
    if (worktree?.claudeAccount) {
      return {
        accountId: binding.accountId,
        source: { kind: 'worktree', worktreeName: worktree.displayName }
      }
    }
    const repo = repoId ? localRepos.find((candidate) => candidate.id === repoId) : undefined
    if (repo?.claudeAccount) {
      return { accountId: binding.accountId, source: { kind: 'project' } }
    }
    const groupId =
      scope?.type === 'folder'
        ? folders.find((folder) => folder.id === scope.folderWorkspaceId)?.projectGroupId
        : repo?.projectGroupId
    const groupName = bindingGroupName(state.projectGroups, groupId)
    return {
      accountId: binding.accountId,
      source: groupName ? { kind: 'group', groupName } : { kind: 'project' }
    }
  }
  const selected =
    state.settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
    state.settings?.activeClaudeManagedAccountId ??
    null
  return { accountId: selected, source: { kind: 'selection' } }
}
