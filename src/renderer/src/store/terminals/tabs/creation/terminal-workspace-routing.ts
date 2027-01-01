import type { AppState } from '../../../types'
import type { Repo } from '#shared/repository/repo-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import { resolveLocalWindowsTerminalShellOverrideForTab } from '#shared/shell/launch/local-windows-terminal-runtime'
import {
  resolveAvailableWindowsTerminalShell,
  WINDOWS_GIT_BASH_SHELL
} from '#shared/shell/launch/windows-terminal-shell'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { getFolderWorkspaceConnectionId } from '@/lib/workspace/ownership/folder-workspace-connection'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import {
  getIndexedWorktreeMap,
  getIndexedWorktreesById
} from '../../../slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

export function isWindowsRendererRuntime(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')
}

function isAllowedRemoteWindowsTerminalShell(shell: string | undefined): boolean {
  return (
    shell === 'powershell.exe' ||
    shell === 'pwsh.exe' ||
    shell === 'cmd.exe' ||
    shell === 'wsl.exe' ||
    shell === WINDOWS_GIT_BASH_SHELL
  )
}

export function resolveCreatedTabShellOverride(
  explicitShellOverride: string | undefined,
  defaultWindowsShell: string | undefined,
  isRemoteWorktree: boolean,
  remotePlatform: NodeJS.Platform | null,
  isWslWorktree: boolean,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): string | undefined {
  if (isRemoteWorktree) {
    if (remotePlatform === 'win32' && isAllowedRemoteWindowsTerminalShell(explicitShellOverride)) {
      return explicitShellOverride
    }
    return undefined
  }
  if (isWindowsRendererRuntime()) {
    const resolved = resolveLocalWindowsTerminalShellOverrideForTab({
      explicitShellOverride,
      defaultWindowsShell,
      isWslWorktree,
      projectRuntime
    })
    return (
      resolveAvailableWindowsTerminalShell(resolved, readLocalGitBashAvailability()) ?? undefined
    )
  }
  if (explicitShellOverride !== undefined) {
    return explicitShellOverride
  }
  return undefined
}

export function worktreeUsesWslPath(
  state: Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'>,
  worktreeId: string
): boolean {
  const parsed = parseWorkspaceKey(worktreeId)
  if (parsed?.type === 'folder') {
    const folderWorkspace = selectFolderWorkspaces(state).find(
      (workspace) => workspace.id === parsed.folderWorkspaceId
    )
    return folderWorkspace ? isWslUncPath(folderWorkspace.folderPath) : false
  }
  const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId)
  return worktree ? isWslUncPath(worktree.path) : false
}

export const WORKTREE_ROUTING_STATE_FIELDS = [
  'folderWorkspaces',
  'projectGroups',
  'repos',
  'worktreesByRepo',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'wslMovedProjects'
] as const

type WorktreeRoutingState = Pick<AppState, (typeof WORKTREE_ROUTING_STATE_FIELDS)[number]>

function resolveRepoForWorktree(state: WorktreeRoutingState, worktreeId: string): Repo | null {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const rows = getIndexedWorktreesById(worktreesByRepo, worktreeId)
  if (rows.length === 0) {
    const repos = getIndexedReposById(state.repos, getRepoIdFromWorktreeId(worktreeId))
    return repos.length === 1 ? repos[0] : null
  }
  // A lone row may carry no host stamp; only same-id rows need the resolved host.
  const hostId = rows.length > 1 ? getResolvedExecutionHostIdForWorktree(state, worktreeId) : null
  const worktree =
    rows.length === 1
      ? rows[0]
      : hostId
        ? findIndexedWorktreeOwnerForHost(worktreesByRepo, worktreeId, hostId)
        : null
  return worktree ? (findRepoOfTwinSafeWorktree(state.repos, worktree) ?? null) : null
}

export function worktreeUsesRemoteConnection(
  state: WorktreeRoutingState,
  worktreeId: string
): boolean {
  const parsedWorkspaceKey = parseWorkspaceKey(worktreeId)
  if (parsedWorkspaceKey?.type === 'folder') {
    return Boolean(getFolderWorkspaceConnectionId(state, parsedWorkspaceKey.folderWorkspaceId))
  }
  return Boolean(resolveRepoForWorktree(state, worktreeId)?.connectionId)
}

export function getRemoteConnectionIdForWorktree(
  state: WorktreeRoutingState,
  worktreeId: string
): string | null {
  const parsedWorkspaceKey = parseWorkspaceKey(worktreeId)
  if (parsedWorkspaceKey?.type === 'folder') {
    return getFolderWorkspaceConnectionId(state, parsedWorkspaceKey.folderWorkspaceId) ?? null
  }
  return resolveRepoForWorktree(state, worktreeId)?.connectionId?.trim() || null
}
