import { translate } from '@/i18n/i18n'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadEnvironmentSummary
} from '#shared/execution-host/managed-orcad-execution-host'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'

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

type ServedFolder = Pick<FolderWorkspace, 'connectionId' | 'projectGroupId'>

type ServedSshRuntimeChannel = {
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
    'This device cannot open files on that SSH host without a connected Orca server.'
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

/** Which records live on the server itself, and which it only proxies from another SSH host. */
function splitByMachine(
  records: readonly Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'>[],
  runtimeHostId: ExecutionHostId
): { onServer: Set<string>; nestedSsh: Set<string> } {
  const onServer = new Set<string>()
  const nestedSsh = new Set<string>()
  for (const record of records) {
    if (record.connectionId?.trim()) {
      nestedSsh.add(record.id)
    } else if (record.executionHostId === runtimeHostId) {
      onServer.add(record.id)
    }
  }
  return { onServer, nestedSsh }
}

/** The worktree's own host decides; without one, its owning server or its repo does. */
function serverOwnsWorktree(
  worktree: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'>,
  server: { id: string; hostId: ExecutionHostId },
  repoIsOnServer: boolean
): boolean {
  const worktreeHost = worktree.hostId?.trim()
  return worktreeHost
    ? worktreeHost === server.hostId
    : repoIsOnServer || worktree.runtimeOwnerEnvironmentId?.trim() === server.id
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

  const repos = splitByMachine(state.repos, runtimeHostId)
  const groups = splitByMachine(state.projectGroups, runtimeHostId)
  const worktreesByRepo = selectWorktreesByRepo(state)
  const folderWorkspaces = selectFolderWorkspaces(state) ?? []
  const isNestedFolder = (folder: ServedFolder): boolean =>
    Boolean(folder.connectionId?.trim() || groups.nestedSsh.has(folder.projectGroupId))

  // Only reuse preferredWorktreeId directly when it is local to this managed server (not a nested SSH proxy).
  if (
    preferredWorktreeId &&
    getResolvedExecutionHostIdForWorktree(state, preferredWorktreeId) === runtimeHostId
  ) {
    const isInNestedFolder = folderWorkspaces.some(
      (folder) => folderWorkspaceKey(folder.id) === preferredWorktreeId && isNestedFolder(folder)
    )
    const isInNestedRepo = Object.entries(worktreesByRepo).some(
      ([repoId, worktrees]) =>
        repos.nestedSsh.has(repoId) && worktrees.some((wt) => wt.id === preferredWorktreeId)
    )
    if (!isInNestedFolder && !isInNestedRepo) {
      return {
        runtimeEnvironmentId,
        worktreeId: preferredWorktreeId,
        worktreePath: preferredWorktreeRoot
      }
    }
  }

  const owner = { id: runtimeEnvironmentId, hostId: runtimeHostId }
  const search: AnchorSearch = {
    bestContaining: null,
    rootMatch: null,
    fallbackAnchor: null
  }

  for (const [repoId, worktrees] of Object.entries(worktreesByRepo)) {
    // Skip repos proxying a nested SSH host behind this server; their filesystem is another machine.
    if (repos.nestedSsh.has(repoId)) {
      continue
    }
    for (const worktree of worktrees) {
      if (serverOwnsWorktree(worktree, owner, repos.onServer.has(repoId))) {
        recordAnchorCandidate(search, worktree.id, worktree.path, preferredWorktreeRoot, targetPath)
      }
    }
  }

  for (const folder of folderWorkspaces) {
    const folderHost =
      folder.executionHostId?.trim() ||
      (groups.onServer.has(folder.projectGroupId) ? runtimeHostId : null)
    if (folderHost === runtimeHostId && !isNestedFolder(folder)) {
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
