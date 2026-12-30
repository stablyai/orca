import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  resolveOwner,
  runtimeEnvironmentIdForWorkspaceOwner
} from '@/lib/workspace/ownership/resolve-owner'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import {
  getLocalProjectExecutionRuntimeContext,
  getLocalRepoProjectExecutionRuntimeContext
} from '@/runtime/hosts/preflight/local-preflight-context'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import {
  resolveNativeChatTabDirectory,
  resolveNativeChatTabDirectoryResolution
} from '../../pane/routing/native-chat-tab-directory'
import type { NativeChatTabDirectoryState } from '../../pane/routing/native-chat-tab-directory'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../../store/types'
import type {
  SkillDiscoveryTarget,
  SkillSourceKind
} from '../../../../../../shared/skills/discovery/skills'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type NativeChatSkillStateInputs = Pick<
  AppState,
  | 'activeRepoId'
  | 'activeWorkspaceExecutionHostId'
  | 'activeWorktreeId'
  | 'detectedWorktreesByRepo'
  | 'floatingWorkspacePath'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'projects'
  | 'repos'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'settings'
  | 'structuredSessionLaunchDirectoryByTabId'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'worktreesByRepo'
>

type NativeChatSkillTab = { id: string; startupCwd?: string }

type NativeChatSkillWorktreeState = NativeChatTabDirectoryState & {
  tabsByWorktree: Record<string, readonly NativeChatSkillTab[]>
}

const GLOBAL_LAUNCH_SKILL_SOURCE_KINDS: SkillSourceKind[] = ['home', 'bundled', 'plugin']

export type NativeChatSkillLaunchContext = {
  hostId?: ExecutionHostId | null
  repoId?: string
}

export type NativeChatSkillDiscoveryContext = {
  key: string
  cwd: string | null
  executionHostKind: 'local' | 'runtime' | 'ssh'
  runtimeTarget: RuntimeClientTarget
  discoveryTarget: SkillDiscoveryTarget
}

export function selectNativeChatSkillStateInputs(state: AppState): NativeChatSkillStateInputs {
  return {
    activeRepoId: state.activeRepoId,
    // Why: the owner resolver needs the picked host and detected rows to tell twins apart.
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    activeWorktreeId: state.activeWorktreeId,
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    floatingWorkspacePath: state.floatingWorkspacePath,
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    projects: state.projects,
    repos: state.repos,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    settings: state.settings,
    structuredSessionLaunchDirectoryByTabId: state.structuredSessionLaunchDirectoryByTabId,
    tabsByWorktree: state.tabsByWorktree,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree,
    worktreesByRepo: selectWorktreesByRepo(state)
  }
}

export function resolveNativeChatSkillDiscoveryCwd(
  state: NativeChatSkillWorktreeState,
  terminalTabId: string
): string | null {
  const found = findNativeChatTab(state, terminalTabId)
  if (!found) {
    return null
  }
  // Scan and cache by pane startup directory, which may differ from the workspace root.
  const startupCwd = found.tab.startupCwd?.trim()
  if (startupCwd) {
    return startupCwd
  }
  return resolveNativeChatTabDirectory(state, terminalTabId, found.worktreeId)
}

/** A missing context that is not a failure: the chat's folder is known soon, when its pin arrives. */
export function isNativeChatSkillDiscoveryAwaitingDirectory(
  state: NativeChatSkillWorktreeState,
  terminalTabId: string
): boolean {
  const found = findNativeChatTab(state, terminalTabId)
  if (!found || found.tab.startupCwd?.trim()) {
    return false
  }
  return (
    resolveNativeChatTabDirectoryResolution(state, terminalTabId, found.worktreeId).status ===
    'awaiting-pin'
  )
}

/** A launch panel has no tab yet: it scans the workspace, repo, or host the agent will start on. */
export function resolveNativeChatSkillDiscoveryContext(
  state: NativeChatSkillStateInputs,
  terminalTabId: string,
  launchWorktreeId?: string,
  launchContext?: NativeChatSkillLaunchContext
): NativeChatSkillDiscoveryContext | null {
  const worktreeId = launchWorktreeId ?? findNativeChatTab(state, terminalTabId)?.worktreeId ?? null
  if (!worktreeId) {
    return resolveLaunchHostSkillDiscoveryContext(state, launchContext)
  }
  const explicitHostId = launchWorktreeId
    ? (parseExecutionHostId(launchContext?.hostId)?.id ?? null)
    : null
  const namedHostId = explicitHostId ?? getExecutionHostIdForWorktree(state, worktreeId)
  const cwd = launchWorktreeId
    ? resolveWorkspaceDirectory(state, launchWorktreeId, namedHostId)
    : resolveNativeChatSkillDiscoveryCwd(state, terminalTabId)
  if (!cwd) {
    return null
  }

  // Why: a server's project can live on its own SSH target, where the server would scan its own disk.
  const named = explicitHostId
    ? resolveOwner(state, { workspaceId: worktreeId, hostId: explicitHostId })
    : null
  const nestedHost = named?.kind === 'resolved' ? parseExecutionHostId(named.owner.at) : null
  const hostId = nestedHost?.kind === 'ssh' ? nestedHost.id : namedHostId
  const parsedHost = parseExecutionHostId(hostId)
  if (parsedHost?.kind === 'ssh') {
    return {
      key: JSON.stringify(['ssh', hostId, cwd]),
      cwd,
      executionHostKind: 'ssh',
      runtimeTarget: { kind: 'local' },
      discoveryTarget: { cwd, worktreeId }
    }
  }

  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, {
    workspaceId: worktreeId,
    ...(explicitHostId ? { hostId: explicitHostId } : {})
  })
  // Why: listing one twin's skills under the other's chat would offer skills that host lacks.
  if (owner.kind === 'ambiguous') {
    return null
  }
  const runtimeEnvironmentId = owner.environmentId
  // Global runtime selection cannot prove pane ownership; ambiguous legacy panes remain not-ready.
  if (parsedHost?.kind === 'runtime' && !runtimeEnvironmentId) {
    return null
  }
  const runtimeTarget: RuntimeClientTarget = runtimeEnvironmentId
    ? { kind: 'environment', environmentId: runtimeEnvironmentId }
    : { kind: 'local' }
  const projectRuntime = runtimeEnvironmentId
    ? undefined
    : getLocalProjectExecutionRuntimeContext(state, worktreeId)
  const projectRuntimeKey =
    projectRuntime?.status === 'resolved'
      ? projectRuntime.runtime.cacheKey
      : projectRuntime?.repair.cacheKey
  return {
    key: JSON.stringify([
      runtimeTarget.kind,
      runtimeTarget.kind === 'environment' ? runtimeTarget.environmentId : null,
      hostId,
      projectRuntimeKey ?? null,
      cwd
    ]),
    cwd,
    executionHostKind: runtimeEnvironmentId ? 'runtime' : 'local',
    runtimeTarget,
    // Let the owning runtime resolve WSL project preferences when this client lacks them.
    discoveryTarget: { cwd, worktreeId, ...(projectRuntime ? { projectRuntime } : {}) }
  }
}

function resolveLaunchHostSkillDiscoveryContext(
  state: NativeChatSkillStateInputs,
  launchContext: NativeChatSkillLaunchContext | undefined
): NativeChatSkillDiscoveryContext | null {
  const parsedHost = parseExecutionHostId(launchContext?.hostId)
  if (!parsedHost) {
    return null
  }
  const repoRows = state.repos.filter(
    (row) => row.id === launchContext?.repoId && getRepoExecutionHostId(row) === parsedHost.id
  )
  const repo = repoRows.length === 1 ? repoRows[0] : null
  const repoPath = repo?.path?.trim() || null
  const cwd =
    repo && repoPath && !isBareRepoPath(state, repo.id, repoPath, parsedHost.id) ? repoPath : null
  // Why every row: copies on different SSH targets leave `repo` null but still aren't on the server.
  if (parsedHost.kind === 'ssh' || repoRows.some((row) => getRepoSshConnectionId(row))) {
    return {
      key: JSON.stringify(['ssh', parsedHost.id, cwd]),
      cwd,
      executionHostKind: 'ssh',
      runtimeTarget: { kind: 'local' },
      discoveryTarget: cwd ? { cwd } : { sourceKinds: GLOBAL_LAUNCH_SKILL_SOURCE_KINDS }
    }
  }
  if (parsedHost.kind === 'runtime') {
    return {
      // Unlike the worktree scan of this folder, this one names no worktree the host could pick WSL from.
      key: JSON.stringify(['launch', 'environment', parsedHost.environmentId, parsedHost.id, cwd]),
      cwd,
      executionHostKind: 'runtime',
      runtimeTarget: { kind: 'environment', environmentId: parsedHost.environmentId },
      discoveryTarget: cwd ? { cwd } : { sourceKinds: GLOBAL_LAUNCH_SKILL_SOURCE_KINDS }
    }
  }
  // The lookup goes by id alone, so give it only this host's copy of the repo.
  const projectRuntime = repo
    ? getLocalRepoProjectExecutionRuntimeContext({ ...state, repos: [repo] }, repo.id)
    : undefined
  const projectRuntimeKey =
    projectRuntime?.status === 'resolved'
      ? projectRuntime.runtime.cacheKey
      : projectRuntime?.repair.cacheKey
  return {
    key: JSON.stringify(['local', null, parsedHost.id, projectRuntimeKey ?? null, cwd]),
    cwd,
    executionHostKind: 'local',
    runtimeTarget: { kind: 'local' },
    discoveryTarget: {
      ...(cwd ? { cwd } : { sourceKinds: GLOBAL_LAUNCH_SKILL_SOURCE_KINDS }),
      ...(projectRuntime ? { projectRuntime } : {})
    }
  }
}

function isBareRepoPath(
  state: NativeChatSkillStateInputs,
  repoId: string,
  repoPath: string,
  hostId: ExecutionHostId
): boolean {
  return (selectWorktreesByRepo(state)[repoId] ?? []).some(
    (worktree) =>
      worktree.isBare === true &&
      worktree.path === repoPath &&
      worktreeOwnerMatchesHost(worktree, hostId)
  )
}

function findNativeChatTab(
  state: Pick<NativeChatSkillWorktreeState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
  tabId: string
): { worktreeId: string; tab: NativeChatSkillTab } | null {
  return (
    findTerminalTab(state.tabsByWorktree, tabId) ??
    findTerminalTab(state.unifiedTabsByWorktree ?? {}, tabId)
  )
}

function findTerminalTab(
  tabsByWorktree: Record<string, readonly NativeChatSkillTab[]>,
  terminalTabId: string
): { worktreeId: string; tab: NativeChatSkillTab } | null {
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    const tab = tabs.find((entry) => entry.id === terminalTabId)
    if (tab) {
      return { worktreeId, tab }
    }
  }
  return null
}
