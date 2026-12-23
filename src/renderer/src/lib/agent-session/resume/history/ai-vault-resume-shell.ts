import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import '../../../workspace/ownership/folder-workspace-connection'
import { findFolderWorkspaceCandidateRepos } from '../../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getAiVaultResumeWorkspaceExecutionHostId } from './ai-vault-resume-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import {
  isWslShellName,
  resolveLocalWindowsTerminalShellOverrideForTab
} from '../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import {
  resolveAvailableWindowsTerminalShell,
  resolveWindowsShellStartupFamily
} from '../../../../../../shared/shell/launch/windows-terminal-shell'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { resolveStartupShell } from '../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { AgentStartupShell } from '../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { findFolderWorkspaceRecord } from '@/store/folder-workspaces/folder-workspace-record-index'
import { getIndexedWorktreeById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'

type AiVaultResumeShellState = Pick<
  AppState,
  | 'activeRepoId'
  | 'activeWorktreeId'
  | 'folderWorkspaces'
  | 'projects'
  | 'repos'
  | 'settings'
  | 'worktreesByRepo'
> &
  Partial<Pick<AppState, 'projectGroups'>>

/** The shell a new local Windows tab in this workspace opens, as its PTY spawn resolves it. */
export function resolveAiVaultResumeWindowsShell(args: {
  state: AiVaultResumeShellState
  worktreeId?: string | null
  projectRuntime?: ProjectExecutionRuntimeResolution
  workspacePath?: string | null
}): string | null | undefined {
  const projectRuntime =
    'projectRuntime' in args
      ? args.projectRuntime
      : getLocalProjectExecutionRuntimeContext(args.state, args.worktreeId, CLIENT_PLATFORM)
  const workspacePath =
    'workspacePath' in args
      ? args.workspacePath
      : getAiVaultResumeWorkspacePath(args.state, args.worktreeId ?? args.state.activeWorktreeId)
  const rawShellOverride = resolveLocalWindowsTerminalShellOverrideForTab({
    explicitShellOverride: undefined,
    defaultWindowsShell: args.state.settings?.terminalWindowsShell,
    isWslWorktree: Boolean(workspacePath && parseWslUncPath(workspacePath)),
    projectRuntime
  })
  return resolveAvailableWindowsTerminalShell(rawShellOverride, readLocalGitBashAvailability())
}

export function resolveAiVaultResumeStartupShell(args: {
  state: AiVaultResumeShellState
  worktreeId?: string | null
  platform: NodeJS.Platform
}): AgentStartupShell {
  // No login-shell probe: quoting and env clearing are deliberately valid in both sh and fish.
  if (args.platform !== 'win32') {
    return 'posix'
  }
  const shellOverride = resolveAiVaultResumeWindowsShell(args)
  const shell = shellOverride ? resolveWindowsShellStartupFamily(shellOverride) : undefined
  return resolveStartupShell(args.platform, shell)
}

export function getAiVaultResumeWorkspacePath(
  state: Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'>,
  worktreeId: string | null | undefined
): string | null {
  if (!worktreeId) {
    return null
  }
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    const folders = selectFolderWorkspaces(state)
    return folders
      ? (findFolderWorkspaceRecord(folders, workspaceScope.folderWorkspaceId)?.folderPath ?? null)
      : null
  }
  const targetWorktreeId =
    workspaceScope?.type === 'worktree' ? workspaceScope.worktreeId : worktreeId
  const worktreesByRepo = selectWorktreesByRepo(state)
  return worktreesByRepo
    ? (getIndexedWorktreeById(worktreesByRepo, targetWorktreeId)?.path ?? null)
    : null
}

type WorkspaceWslDistroState = Pick<AppState, 'folderWorkspaces' | 'repos' | 'worktreesByRepo'> &
  Partial<
    Pick<AppState, 'activeRepoId' | 'activeWorktreeId' | 'projects' | 'settings' | 'projectGroups'>
  >

type WorkspaceWslDistroCacheEntry = {
  folders: unknown
  worktrees: unknown
  projectGroups: unknown
  projects: unknown
  settings: unknown
  activeRepoId: string | null | undefined
  activeWorktreeId: string | null | undefined
  clientPlatform: NodeJS.Platform
  byWorkspaceId: Map<string, string | null | undefined>
}

const WORKSPACE_WSL_DISTRO_CACHE_MAX = 512
const workspaceWslDistroCache = new WeakMap<
  WorkspaceWslDistroState['repos'],
  WorkspaceWslDistroCacheEntry
>()

export function getAiVaultResumeWorkspaceWslDistro(
  state: WorkspaceWslDistroState,
  workspaceId: string | null | undefined
): string | null | undefined {
  const folderWorkspaces = selectFolderWorkspaces(state)
  const worktreesByRepo = selectWorktreesByRepo(state)
  const cacheKey = workspaceId ?? '\0'
  let cacheEntry: WorkspaceWslDistroCacheEntry | undefined
  if (Array.isArray(state.repos)) {
    const existing = workspaceWslDistroCache.get(state.repos)
    if (
      existing &&
      existing.folders === folderWorkspaces &&
      existing.worktrees === worktreesByRepo &&
      existing.projectGroups === state.projectGroups &&
      existing.projects === state.projects &&
      existing.settings === state.settings &&
      existing.activeRepoId === state.activeRepoId &&
      existing.activeWorktreeId === state.activeWorktreeId &&
      existing.clientPlatform === CLIENT_PLATFORM
    ) {
      if (existing.byWorkspaceId.has(cacheKey)) {
        return existing.byWorkspaceId.get(cacheKey)
      }
      cacheEntry = existing
    } else {
      cacheEntry = {
        folders: folderWorkspaces,
        worktrees: worktreesByRepo,
        projectGroups: state.projectGroups,
        projects: state.projects,
        settings: state.settings,
        activeRepoId: state.activeRepoId,
        activeWorktreeId: state.activeWorktreeId,
        clientPlatform: CLIENT_PLATFORM,
        byWorkspaceId: new Map()
      }
      workspaceWslDistroCache.set(state.repos, cacheEntry)
    }
  }
  const result = computeAiVaultResumeWorkspaceWslDistro(
    state,
    folderWorkspaces,
    worktreesByRepo,
    workspaceId
  )
  if (cacheEntry) {
    if (cacheEntry.byWorkspaceId.size >= WORKSPACE_WSL_DISTRO_CACHE_MAX) {
      cacheEntry.byWorkspaceId.clear()
    }
    cacheEntry.byWorkspaceId.set(cacheKey, result)
  }
  return result
}

function computeAiVaultResumeWorkspaceWslDistro(
  state: WorkspaceWslDistroState,
  folderWorkspaces: ReturnType<typeof selectFolderWorkspaces<WorkspaceWslDistroState>>,
  worktreesByRepo: ReturnType<typeof selectWorktreesByRepo<WorkspaceWslDistroState>>,
  workspaceId: string | null | undefined
): string | null | undefined {
  const workspacePath = getAiVaultResumeWorkspacePath(state, workspaceId)
  const workspaceKey = workspaceId ? parseWorkspaceKey(workspaceId) : null
  const runtimeState = {
    activeRepoId: state.activeRepoId ?? null,
    activeWorktreeId: state.activeWorktreeId ?? null,
    projects: state.projects ?? [],
    settings: state.settings ?? null,
    folderWorkspaces,
    projectGroups: state.projectGroups ?? [],
    repos: state.repos,
    worktreesByRepo
  }
  const isFolder = workspaceKey?.type === 'folder'
  if (
    isFolder &&
    getAiVaultResumeWorkspaceExecutionHostId(runtimeState, workspaceId ?? null) !==
      LOCAL_EXECUTION_HOST_ID
  ) {
    return null
  }
  const runtime = getLocalProjectExecutionRuntimeContext(
    runtimeState,
    workspaceKey?.type === 'worktree' ? workspaceKey.worktreeId : workspaceId,
    CLIENT_PLATFORM
  )
  if (runtime?.status === 'repair-required') {
    return undefined
  }
  if (runtime?.status === 'resolved') {
    return runtime.runtime.kind === 'wsl' ? runtime.runtime.distro : null
  }
  const uncDistro = workspacePath ? (parseWslUncPath(workspacePath)?.distro ?? null) : null
  if (uncDistro) {
    return uncDistro
  }
  if (
    CLIENT_PLATFORM === 'win32' &&
    isWslShellName(
      resolveAiVaultResumeWindowsShell({
        state: runtimeState,
        worktreeId: workspaceId,
        projectRuntime: runtime,
        workspacePath
      }) ?? undefined
    ) &&
    (isFolder ||
      getAiVaultResumeWorkspaceExecutionHostId(runtimeState, workspaceId ?? null) ===
        LOCAL_EXECUTION_HOST_ID)
  ) {
    // Match PTY spawn: local Windows tabs opening wsl.exe belong to the configured distro (or unknown default).
    return state.settings?.terminalWindowsWslDistro?.trim() || undefined
  }
  return isFolder &&
    findFolderWorkspaceCandidateRepos(runtimeState, workspaceKey.folderWorkspaceId).length > 1
    ? undefined
    : null
}
