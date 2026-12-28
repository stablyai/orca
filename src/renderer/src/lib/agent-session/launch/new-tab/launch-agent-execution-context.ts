import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AgentStartupShell } from '../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { launchHostIsRemote } from '../../../../../../shared/agent-launch/startup/agent-launch-remote'
import {
  getConnectionIdFromState,
  getConnectionIdForWorktreeCopy
} from '@/lib/workspace/ownership/connection-owner-resolution'
import type { LaunchAgentInNewTabArgs } from './launch-agent-in-new-tab-args'
import {
  refineLocalLaunchPlatform,
  resolveExecutionHostAgentStartupShell,
  resolveNamedExecutionHostPlatform,
  resolveRepoExecutionHostPlatform,
  resolveWorktreeExecutionHostPlatform,
  type KnownExecutionHostPlatform
} from '@/runtime/hosts/platform/execution-host-facts'
import type { ExecutionHostPlatformFact } from '@/runtime/hosts/platform/execution-host-platform-fact'
import type { useAppStore } from '@/store/index'
import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import {
  getLocalProjectExecutionRuntimeContext,
  getLocalRepoProjectExecutionRuntimeContext
} from '@/runtime/hosts/preflight/local-preflight-context'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { resolveLocalWindowsTerminalShellOverrideForTab } from '../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { terminalTabOwnHostId } from '#shared/workspace-layout/editor-tabs/workspace-layout-tab-host'
import type { TerminalCreationExecutionFacts } from '@/store/terminals/terminal-contracts'

export type AgentLaunchExecutionContext = {
  /** `undefined` means rival host rows disagree, which is not evidence of a remote. */
  worktreeSshConnectionId: string | null | undefined
  resolvedLaunchPlatform: NodeJS.Platform
  isRemote: boolean
  /** Only set for a local Windows launch; remote targets need their own shell signal. */
  queuedShell: AgentStartupShell | undefined
}

export type ExecutionHostLaunch = {
  /** The host fact, with a local launch's OS refined by the caller's platform (e.g. WSL). */
  host: KnownExecutionHostPlatform
  isRemote: boolean
  shell: AgentStartupShell | undefined
}

/** One host-fact-to-launch mapping, so preflight checks the OS, remoteness and shell the launch uses. */
export function resolveExecutionHostLaunch(
  fact: ExecutionHostPlatformFact,
  args: {
    launchPlatform: NodeJS.Platform | undefined
    workspacePath: string | null | undefined
    /** This client's Windows shell setting; only a local host reads it. */
    terminalWindowsShell: string | null | undefined
  }
): ExecutionHostLaunch | { unavailable: Extract<ExecutionHostPlatformFact, { kind: 'withheld' }> } {
  if (fact.kind === 'withheld') {
    return { unavailable: fact }
  }
  const host = refineLocalLaunchPlatform(fact, args.launchPlatform)
  return {
    host,
    isRemote: launchHostIsRemote(host.hostKind, args.workspacePath),
    shell: resolveExecutionHostAgentStartupShell(host, args.terminalWindowsShell)
  }
}

/** The Windows shell a new local tab spawns, which a project runtime can override (e.g. WSL setting, Windows runtime). */
export function resolveNewTabWindowsShell(
  terminalWindowsShell: string | null | undefined,
  workspacePath: string | null | undefined,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): string | undefined {
  return resolveLocalWindowsTerminalShellOverrideForTab({
    explicitShellOverride: undefined,
    defaultWindowsShell: terminalWindowsShell ?? undefined,
    isWslWorktree: Boolean(workspacePath && isWslUncPath(workspacePath)),
    projectRuntime
  })
}

/** A repo-target launch before its worktree exists: the repo's host and the tab shell its project runtime spawns. */
export function resolveRepoExecutionHostLaunch(
  store: ReturnType<typeof useAppStore.getState>,
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
  launchPlatform: NodeJS.Platform | undefined
): {
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
  launch: ReturnType<typeof resolveExecutionHostLaunch>
} {
  const projectRuntime = repo.connectionId?.trim()
    ? undefined
    : getLocalRepoProjectExecutionRuntimeContext(store, repo.id, CLIENT_PLATFORM)
  // Why: the agent runs on the repo's execution host, so its OS decides quoting, not this client's (#27971).
  const fact = resolveRepoExecutionHostPlatform(
    store,
    readRuntimeStatuses(),
    repo,
    () => projectRuntime
  )
  const launch = resolveExecutionHostLaunch(fact, {
    launchPlatform,
    workspacePath: repo.path,
    terminalWindowsShell: resolveNewTabWindowsShell(
      store.settings?.terminalWindowsShell,
      repo.path,
      projectRuntime
    )
  })
  return { projectRuntime, launch }
}

/** Scope the ordinary owner resolvers without changing the user's live selection. */
export function agentTabLaunchStore(
  store: ReturnType<typeof useAppStore.getState>,
  args: Pick<LaunchAgentInNewTabArgs, 'worktreeId' | 'workspaceExecutionHostId'>
): ReturnType<typeof useAppStore.getState> {
  const hostId = args.workspaceExecutionHostId
  return hostId &&
    (store.activeWorktreeId !== args.worktreeId || store.activeWorkspaceExecutionHostId !== hostId)
    ? createDraftOverlay(store, {
        activeWorktreeId: args.worktreeId,
        activeWorkspaceExecutionHostId: hostId
      })
    : store
}

/** Creation facts for a tab that runs on another host than its workspace's; undefined for all others. */
export function ownHostTabFacts(
  args: Pick<LaunchAgentInNewTabArgs, 'worktreeId' | 'workspaceExecutionHostId'>,
  platform: NodeJS.Platform
): TerminalCreationExecutionFacts | undefined {
  const hostId = terminalTabOwnHostId(args.worktreeId, args.workspaceExecutionHostId)
  return hostId ? { hostId, connectionId: null, platform, isRemote: true, isWsl: false } : undefined
}

/** Preparation returns facts; the launch action owns failure presentation. */
export function resolveAgentLaunchExecutionContext(
  store: ReturnType<typeof useAppStore.getState>,
  args: Pick<LaunchAgentInNewTabArgs, 'worktreeId' | 'launchPlatform' | 'workspaceExecutionHostId'>
):
  | AgentLaunchExecutionContext
  | { unavailable: Extract<ExecutionHostPlatformFact, { kind: 'withheld' }> } {
  // Why: `undefined` (rival host rows disagree) is not evidence of a remote; main rejects it anyway.
  const worktreeSshConnectionId = args.workspaceExecutionHostId
    ? getConnectionIdForWorktreeCopy(store, args.worktreeId, args.workspaceExecutionHostId)
    : getConnectionIdFromState(store, args.worktreeId)
  // Why getKnownWorktreeById: folder workspaces are not in allWorktrees, and their path marks WSL.
  const workspacePath = (
    store.getKnownWorktreeById?.(args.worktreeId, args.workspaceExecutionHostId) ??
    store.allWorktrees?.().find((entry) => entry.id === args.worktreeId)
  )?.path
  // Why: the agent runs on the workspace's execution host, so its OS and shell decide quoting (#22204).
  const fact =
    args.worktreeId === FLOATING_TERMINAL_WORKTREE_ID && args.workspaceExecutionHostId
      ? // Why: no row places the floating workspace, so only the launch can name its host.
        resolveNamedExecutionHostPlatform(
          store,
          readRuntimeStatuses(),
          args.workspaceExecutionHostId
        )
      : resolveWorktreeExecutionHostPlatform(
          store,
          readRuntimeStatuses(),
          args.worktreeId,
          workspacePath,
          args.workspaceExecutionHostId
        )
  const launch = resolveExecutionHostLaunch(fact, {
    launchPlatform: args.launchPlatform,
    workspacePath,
    terminalWindowsShell: resolveNewTabWindowsShell(
      store.settings?.terminalWindowsShell,
      workspacePath,
      getLocalProjectExecutionRuntimeContext(store, args.worktreeId, CLIENT_PLATFORM)
    )
  })
  if ('unavailable' in launch) {
    return launch
  }
  return {
    worktreeSshConnectionId,
    resolvedLaunchPlatform: launch.host.platform,
    isRemote: launch.isRemote,
    queuedShell: launch.shell
  }
}
