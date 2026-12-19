import { translate } from '@/i18n/i18n'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadEnvironmentSummary
} from '../../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type ServedSshRuntimeChannelState = Omit<
  WorktreeRuntimeOwnerState,
  'runtimeEnvironments' | 'repos' | 'worktreesByRepo' | 'projectGroups' | 'folderWorkspaces'
> & {
  runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  worktreesByRepo: Record<
    string,
    readonly Pick<Worktree, 'id' | 'repoId' | 'path' | 'hostId' | 'runtimeOwnerEnvironmentId'>[]
  >
  projectGroups: readonly Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'>[]
  folderWorkspaces?: readonly Pick<
    FolderWorkspace,
    'id' | 'folderPath' | 'projectGroupId' | 'connectionId' | 'executionHostId'
  >[]
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
}

export type ServedSshRuntimeChannel = {
  runtimeEnvironmentId: string
  worktreeId: string
  worktreePath: string | null
}

type AnchorCandidate = {
  worktreeId: string
  worktreePath: string
}

type AnchorSearch = {
  bestContaining: (AnchorCandidate & { length: number }) | null
  rootMatch: AnchorCandidate | null
  fallbackAnchor: AnchorCandidate | null
}

export function sshFileChannelUnavailableMessage(): string {
  return translate(
    'auto.components.editor.MarkdownPreview.sshChannelUnavailable',
    'This device cannot open files on that SSH host without a connected Quibo server.'
  )
}

function normalizedPathLength(path: string): number {
  return path.replaceAll('\\', '/').length
}

function recordAnchorCandidate(
  search: AnchorSearch,
  worktreeId: string,
  worktreePath: string,
  preferredWorktreeRoot: string | null,
  targetPath: string
): void {
  if (!search.fallbackAnchor) {
    search.fallbackAnchor = { worktreeId, worktreePath }
  }
  if (preferredWorktreeRoot && worktreePath === preferredWorktreeRoot && !search.rootMatch) {
    search.rootMatch = { worktreeId, worktreePath }
  }
  if (relativePathInsideRoot(worktreePath, targetPath) !== null) {
    const length = normalizedPathLength(worktreePath)
    if (!search.bestContaining || length > search.bestContaining.length) {
      search.bestContaining = { worktreeId, worktreePath, length }
    }
  }
}

/** Resolve the managed Orca server serving an SSH host and a local workspace anchor on it; null if unserved. */
export function resolveServedSshRuntimeChannel(
  state: ServedSshRuntimeChannelState | undefined,
  connectionId: string,
  preferredWorktreeId: string | null,
  preferredWorktreeRoot: string | null,
  targetPath: string
): ServedSshRuntimeChannel | null {
  if (!state) {
    return null
  }
  const server = state.runtimeEnvironments?.find(
    (environment) => getManagedOrcadSshTargetId(environment) === connectionId
  )
  const runtimeEnvironmentId = server?.id.trim() || null
  if (!runtimeEnvironmentId) {
    return null
  }
  const runtimeHostId = toRuntimeExecutionHostId(runtimeEnvironmentId)

  const runtimeRepoIds = new Set<string>()
  const nestedSshRepoIds = new Set<string>()
  for (const repo of state.repos) {
    if (repo.connectionId?.trim()) {
      nestedSshRepoIds.add(repo.id)
    } else if (repo.executionHostId === runtimeHostId) {
      runtimeRepoIds.add(repo.id)
    }
  }

  const runtimeGroupIds = new Set<string>()
  const nestedSshGroupIds = new Set<string>()
  for (const group of state.projectGroups) {
    if (group.connectionId?.trim()) {
      nestedSshGroupIds.add(group.id)
    } else if (group.executionHostId === runtimeHostId) {
      runtimeGroupIds.add(group.id)
    }
  }

  const worktreesByRepo = selectWorktreesByRepo(state)
  const folderWorkspaces = selectFolderWorkspaces(state) ?? []

  // Only reuse preferredWorktreeId directly when it is local to this managed server (not a nested SSH proxy).
  if (
    preferredWorktreeId &&
    getResolvedExecutionHostIdForWorktree(state, preferredWorktreeId) === runtimeHostId
  ) {
    const isNestedFolder = folderWorkspaces.some(
      (folder) =>
        folderWorkspaceKey(folder.id) === preferredWorktreeId &&
        Boolean(folder.connectionId?.trim() || nestedSshGroupIds.has(folder.projectGroupId))
    )
    const isNestedRepo = Object.entries(worktreesByRepo).some(
      ([repoId, worktrees]) =>
        nestedSshRepoIds.has(repoId) && worktrees.some((wt) => wt.id === preferredWorktreeId)
    )
    if (!isNestedFolder && !isNestedRepo) {
      return {
        runtimeEnvironmentId,
        worktreeId: preferredWorktreeId,
        worktreePath: preferredWorktreeRoot
      }
    }
  }

  const search: AnchorSearch = {
    bestContaining: null,
    rootMatch: null,
    fallbackAnchor: null
  }

  for (const [repoId, worktrees] of Object.entries(worktreesByRepo)) {
    // Skip repos proxying a nested SSH host behind this server; their filesystem is another machine.
    if (nestedSshRepoIds.has(repoId)) {
      continue
    }
    const repoOwnedByRuntime = runtimeRepoIds.has(repoId)
    for (const worktree of worktrees) {
      const worktreeHost = worktree.hostId?.trim() || null
      const worktreeRuntimeEnv = worktree.runtimeOwnerEnvironmentId?.trim() || null
      const ownedByRuntimeHost =
        worktreeHost === runtimeHostId ||
        (!worktreeHost && (worktreeRuntimeEnv === runtimeEnvironmentId || repoOwnedByRuntime))
      if (ownedByRuntimeHost) {
        recordAnchorCandidate(search, worktree.id, worktree.path, preferredWorktreeRoot, targetPath)
      }
    }
  }

  for (const folder of folderWorkspaces) {
    if (folder.connectionId?.trim() || nestedSshGroupIds.has(folder.projectGroupId)) {
      continue
    }
    const folderHost = folder.executionHostId?.trim() || null
    const ownedByRuntimeHost =
      folderHost === runtimeHostId || (!folderHost && runtimeGroupIds.has(folder.projectGroupId))
    if (ownedByRuntimeHost) {
      recordAnchorCandidate(
        search,
        folderWorkspaceKey(folder.id),
        folder.folderPath,
        preferredWorktreeRoot,
        targetPath
      )
    }
  }

  const chosen = search.bestContaining ?? search.rootMatch ?? search.fallbackAnchor
  if (!chosen) {
    return null
  }
  return {
    runtimeEnvironmentId,
    worktreeId: chosen.worktreeId,
    worktreePath: chosen.worktreePath
  }
}
