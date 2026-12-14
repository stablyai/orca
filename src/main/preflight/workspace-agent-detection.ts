import type { ProjectExecutionRuntimeResolution } from '../../shared/execution-host/project-execution-runtime'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { ProjectLaunchContext } from '../../shared/rpc-contract/preflight/preflight-params'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { WORKSPACE_ON_OTHER_RUNTIME } from '../../shared/remote-runtime/protocol/preflight-runtime-capabilities'
import { refreshAtRestCommandContext } from '../native-chat/agent-session-wire/options/at-rest-command-context'
import { captureHostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import {
  findFolderWorkspaceCandidateRepos,
  resolveFolderWorkspaceHost,
  type QualifiedFolderWorkspaceSelection
} from '../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  resolveLocalProjectRuntimeForProject,
  resolveLocalWorkspaceRuntime,
  type ProjectRuntimeResolutionStore
} from '../workspaces/execution-host/local-project-runtime-resolution'
import { resolveLocalMultiRepoFolderRuntime } from '../workspaces/execution-host/local-folder-runtime'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import {
  resolveWorktreeHostRouting,
  type WorktreeHostRouting
} from '../runtime/workspaces/catalog/worktree-launch-host-repo'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import {
  detectInstalledAgents,
  detectInstalledAgentsWithShellPathHydration,
  refreshShellPathAndDetectAgents,
  type RefreshAgentsResult
} from './agent-detection'
import { refreshAgentCommandSearchPath } from '../ipc/command-path/agent-detection-shell-path'
import {
  agentCommandOverrideDetectionOptions,
  type InstalledAgentDetectionOptions
} from './installed-agent-detection'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import { notifyAgentsRefreshedOnHost } from './agents-refreshed-on-host'

export type AgentDetectionHost =
  | { kind: 'local'; context?: PreflightRuntimeContext }
  | { kind: 'ssh'; connectionId: string }

export type WorkspaceAgentDetectionStore = ProjectRuntimeResolutionStore & {
  getRepos?: () => Repo[]
  getFolderWorkspaces?: () => FolderWorkspace[]
  getProjectGroups?: () => ProjectGroup[]
}

export const HOST_DEFAULT_AGENT_DETECTION: AgentDetectionHost = { kind: 'local' }

/** The configured Windows Agent runtime, which desktop probes with nothing focused (#18837). */
export function resolveConfiguredWindowsAgentDetectionHost(
  store: WorkspaceAgentDetectionStore
): AgentDetectionHost {
  if (process.platform !== 'win32' || !store.getSettings?.().localWindowsRuntimeDefault) {
    return HOST_DEFAULT_AGENT_DETECTION
  }
  // 'local-project' is the renderer's id for a runtime resolved without a project.
  const projectRuntime = resolveLocalProjectRuntimeForProject(store, {
    id: 'local-project',
    localWindowsRuntimePreference: { kind: 'inherit-global' }
  })
  return projectRuntime
    ? { kind: 'local', context: { projectRuntime } }
    : HOST_DEFAULT_AGENT_DETECTION
}

export type AgentDetectionWorkspace =
  | {
      kind: 'folder'
      folderWorkspaceId: string
      selected?: QualifiedFolderWorkspaceSelection
    }
  | { kind: 'worktree'; repoId: string; path: string; hostId?: string | null }

type ResolvedWorkspace =
  | { kind: 'ssh'; connectionId: string }
  | { kind: 'local'; repo: Repo; path: string }
  | { kind: 'folder-runtime'; projectRuntime: ProjectExecutionRuntimeResolution }

/** Resolve from host-owned workspace settings; unplaced workspaces retain the legacy host default. */
export function resolveWorkspaceAgentDetectionHost(
  store: WorkspaceAgentDetectionStore,
  workspace: AgentDetectionWorkspace,
  worktreeRouting?: WorktreeHostRouting<Repo>
): AgentDetectionHost {
  const resolved =
    workspace.kind === 'folder'
      ? resolveFolderWorkspace(store, workspace.folderWorkspaceId, workspace.selected)
      : resolveWorktree(store, workspace, worktreeRouting)
  if (!resolved) {
    return HOST_DEFAULT_AGENT_DETECTION
  }
  if (resolved.kind === 'ssh') {
    return resolved
  }
  const projectRuntime =
    resolved.kind === 'folder-runtime'
      ? resolved.projectRuntime
      : resolveLocalWorkspaceRuntime(store, resolved.repo, resolved.path)
  return projectRuntime
    ? { kind: 'local', context: { projectRuntime } }
    : HOST_DEFAULT_AGENT_DETECTION
}

function resolveWorktree(
  store: WorkspaceAgentDetectionStore,
  worktree: Extract<AgentDetectionWorkspace, { kind: 'worktree' }>,
  resolvedRouting?: WorktreeHostRouting<Repo>
): ResolvedWorkspace | null {
  // Same repo IDs can exist on several hosts; resolve the worktree owner rather than take the first.
  const routing = resolvedRouting ?? resolveWorktreeHostRouting(store.getRepos?.() ?? [], worktree)
  if (routing.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  if (routing.kind === 'unowned') {
    return null
  }
  const sshTargetId = getSshTargetIdForExecutionHost(routing.hostId)
  if (sshTargetId) {
    return { kind: 'ssh', connectionId: sshTargetId }
  }
  // Another runtime's CLI list cannot describe this workspace.
  if (parseExecutionHostId(routing.hostId)?.kind === 'runtime') {
    throw new Error(WORKSPACE_ON_OTHER_RUNTIME)
  }
  return routing.hostId === LOCAL_EXECUTION_HOST_ID && routing.repo
    ? { kind: 'local', repo: routing.repo, path: worktree.path }
    : null
}

function resolveFolderWorkspace(
  store: WorkspaceAgentDetectionStore,
  folderWorkspaceId: string,
  selected?: QualifiedFolderWorkspaceSelection
): ResolvedWorkspace | null {
  if (selected && selected.workspace.id !== folderWorkspaceId) {
    throw new Error('worktree_execution_host_unresolved')
  }
  const state = {
    folderWorkspaces: selected ? [selected.workspace] : (store.getFolderWorkspaces?.() ?? []),
    projectGroups: store.getProjectGroups?.() ?? [],
    repos: store.getRepos?.() ?? []
  }
  const host = selected
    ? parseExecutionHostId(selected.hostId)
    : resolveFolderWorkspaceHost(state, folderWorkspaceId)
  if (!host) {
    throw new Error('worktree_execution_host_unresolved')
  }
  if (host.kind === 'ssh') {
    return { kind: 'ssh', connectionId: host.targetId }
  }
  if (host.kind === 'ambiguous') {
    throw new Error('worktree_execution_host_unresolved')
  }
  if (host.kind === 'runtime') {
    throw new Error(WORKSPACE_ON_OTHER_RUNTIME)
  }
  const folder = state.folderWorkspaces.find((entry) => entry.id === folderWorkspaceId)
  const candidates = findFolderWorkspaceCandidateRepos(state, folderWorkspaceId)
  // Multi-repo folders have no unique project runtime to choose.
  const repo = candidates.length === 1 ? candidates[0] : undefined
  if (host.kind !== 'local' || !folder) {
    return null
  }
  if (repo) {
    return getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      ? { kind: 'local', repo, path: folder.folderPath }
      : null
  }
  const selectedFolder = selected && { ...selected.workspace, executionHostId: selected.hostId }
  const projectRuntime = resolveLocalMultiRepoFolderRuntime(
    store,
    folderWorkspaceId,
    selectedFolder
  )
  return projectRuntime ? { kind: 'folder-runtime', projectRuntime } : null
}

export async function detectAgentsOnHost(
  host: AgentDetectionHost,
  options?: InstalledAgentDetectionOptions
): Promise<string[]> {
  // Unserved hosts are unverifiable; [] would falsely cache no installed agents.
  if (host.kind === 'ssh') {
    throw new SshHostNotServedError(host.connectionId)
  }
  return detectInstalledAgentsWithShellPathHydration(host.context, options)
}

/** Background detection in a WSL runtime refuses a stopped distro (E9); a user act for it passes. */
export async function assertAgentDetectionHostRunning(host: AgentDetectionHost): Promise<void> {
  const wslTarget = host.kind === 'local' ? getPreflightWslTarget(host.context) : null
  if (wslTarget) {
    await assertWslDistroRunningForExec(wslTarget.distro)
  }
}

function haveSameDetectedAgents(
  previous: readonly string[] | undefined,
  next: readonly string[]
): boolean {
  if (!previous || previous.length !== next.length) {
    return false
  }
  const previousSet = new Set(previous)
  return previousSet.size === next.length && next.every((agent) => previousSet.has(agent))
}

export async function refreshAgentsOnHost(
  host: AgentDetectionHost,
  options?: InstalledAgentDetectionOptions,
  userInitiated = false,
  background?: { previousAgents: readonly string[] }
): Promise<RefreshAgentsResult> {
  if (host.kind === 'ssh') {
    throw new SshHostNotServedError(host.connectionId)
  }
  const wsl = getPreflightWslTarget(host.context)
  if (background) {
    // Background revalidation stays cheap while unchanged; only an actual inventory change retires/notifies host caches.
    const result = wsl
      ? {
          agents: await detectInstalledAgents(host.context, {
            ...options,
            refreshWslGuestEnv: true
          }),
          addedPathSegments: [],
          shellHydrationOk: true,
          pathSource: 'sync_seed_only' as const,
          pathFailureReason: 'none' as const
        }
      : process.platform === 'win32'
        ? await (async (): Promise<RefreshAgentsResult> => {
            await refreshAgentCommandSearchPath(true, host.context)
            return {
              agents: await detectInstalledAgents(host.context, options),
              addedPathSegments: [],
              shellHydrationOk: true,
              pathSource: 'sync_seed_only',
              pathFailureReason: 'none'
            }
          })()
        : await refreshShellPathAndDetectAgents(host.context, options, 'if-idle')
    if (
      !result.shellHydrationOk &&
      background.previousAgents.some((agent) => !result.agents.includes(agent))
    ) {
      throw new Error(`Background shell hydration failed (${result.pathFailureReason})`)
    }
    if (haveSameDetectedAgents(background.previousAgents, result.agents)) {
      return result
    }
    if (!wsl) {
      await refreshAtRestCommandContext(() => captureHostShellEnvironment())
    }
    notifyAgentsRefreshedOnHost(false)
    return result
  }
  const refresh = async (): Promise<RefreshAgentsResult> => {
    const detect = () =>
      options
        ? refreshShellPathAndDetectAgents(host.context, options)
        : refreshShellPathAndDetectAgents(host.context)
    const result = wsl ? await detect() : await captureHostShellEnvironment(detect)
    notifyAgentsRefreshedOnHost(userInitiated && !wsl)
    return result
  }
  return wsl ? refresh() : refreshAtRestCommandContext(refresh)
}

/** A prospective workspace uses the create route's resolved repo, never a client host guess. */
export async function detectProjectLaunchContext(
  store: WorkspaceAgentDetectionStore,
  repo: Repo,
  onlyTuiAgent?: TuiAgent
): Promise<ProjectLaunchContext> {
  const host = getRepoExecutionHostId(repo)
  const ssh = getSshTargetIdForExecutionHost(host)
  if (parseExecutionHostId(host)?.kind === 'runtime') {
    throw new Error(WORKSPACE_ON_OTHER_RUNTIME)
  }
  const projectRuntime = ssh ? undefined : resolveLocalWorkspaceRuntime(store, repo, repo.path)
  if (!ssh && !projectRuntime) {
    throw new Error('worktree_execution_host_unresolved')
  }
  const overrides = agentCommandOverrideDetectionOptions(store.getSettings?.().agentCmdOverrides)
  const agents = await detectAgentsOnHost(
    ssh ? { kind: 'ssh', connectionId: ssh } : { kind: 'local', context: { projectRuntime } },
    onlyTuiAgent ? { ...overrides, onlyTuiAgent } : overrides
  )
  return {
    agents: agents.filter(isTuiAgent),
    workspaceKind: isFolderRepo(repo) ? 'folder' : 'git-worktree',
    executionContext: projectRuntime ? { kind: 'host', projectRuntime } : { kind: 'ssh' }
  }
}
