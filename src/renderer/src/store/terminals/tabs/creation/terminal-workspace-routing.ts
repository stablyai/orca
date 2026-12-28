import type { AppState } from '../../../types'
import type { Repo } from '#shared/repository/repo-types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { resolveLocalWindowsTerminalShellOverrideForTab } from '../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import {
  resolveAvailableWindowsTerminalShell,
  WINDOWS_GIT_BASH_SHELL
} from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { getFolderWorkspaceConnectionId } from '@/lib/workspace/ownership/folder-workspace-connection'
import { findRepoOfWorktree } from '../../../repos/repo-host-identity'
import { getIndexedReposById } from '../../../repos/repository-catalog-index'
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

export function isAllowedRemoteWindowsTerminalShell(shell: string | undefined): boolean {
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

const normalizedConnectionId = (repo: Pick<Repo, 'connectionId'>): string | null =>
  repo.connectionId?.trim() || null

/** Resolve the worktree's own host row so same-id repo twins on another host cannot claim its connection. */
function findConnectionRepoForWorktree(
  state: Pick<AppState, 'repos' | 'worktreesByRepo'>,
  worktreeId: string
): Repo | null {
  const directRows = getIndexedReposById(state.repos, getRepoIdFromWorktreeId(worktreeId))
  if (directRows.length === 1) {
    return directRows[0]
  }
  const worktrees = getIndexedWorktreesById(selectWorktreesByRepo(state), worktreeId)
  const repoRows =
    directRows.length > 0
      ? directRows
      : worktrees[0]
        ? getIndexedReposById(state.repos, worktrees[0].repoId)
        : []
  if (repoRows.length <= 1) {
    return repoRows[0] ?? null
  }
  if (
    repoRows.every((row) => normalizedConnectionId(row) === normalizedConnectionId(repoRows[0]))
  ) {
    return repoRows[0]
  }
  let matched: Repo | null = null
  for (const worktree of worktrees) {
    const candidate = findRepoOfWorktree(repoRows, worktree)
    if (!candidate) {
      continue
    }
    if (matched && normalizedConnectionId(matched) !== normalizedConnectionId(candidate)) {
      return null
    }
    matched = candidate
  }
  // Without a worktree host to separate same-id twins, keep ambiguous duplicates local.
  return matched
}

export function worktreeUsesRemoteConnection(
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'>,
  worktreeId: string
): boolean {
  const parsedWorkspaceKey = parseWorkspaceKey(worktreeId)
  if (parsedWorkspaceKey?.type === 'folder') {
    return Boolean(getFolderWorkspaceConnectionId(state, parsedWorkspaceKey.folderWorkspaceId))
  }
  return Boolean(findConnectionRepoForWorktree(state, worktreeId)?.connectionId)
}

export function getRemoteConnectionIdForWorktree(
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'>,
  worktreeId: string
): string | null {
  const parsedWorkspaceKey = parseWorkspaceKey(worktreeId)
  if (parsedWorkspaceKey?.type === 'folder') {
    return getFolderWorkspaceConnectionId(state, parsedWorkspaceKey.folderWorkspaceId) ?? null
  }
  const repo = findConnectionRepoForWorktree(state, worktreeId)
  return repo ? normalizedConnectionId(repo) : null
}
