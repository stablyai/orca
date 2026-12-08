import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ParsedExecutionHost,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { relayedWslHostPlatform } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import { resolveHostAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '../../../lib/workspace/ownership/connection-owner-resolution'
import { getLocalProjectExecutionRuntimeContext } from '../preflight/local-preflight-context'
import { readLocalGitBashAvailability } from '../capabilities/local-git-bash-availability'
import { CLIENT_PLATFORM } from '../../../lib/workspace/creation/new-workspace'
import {
  getExecutionHostIdForWorktree,
  getResourceExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '../../../lib/workspace/ownership/worktree-runtime-owner'
import { translate } from '@/i18n/i18n'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import type { AgentStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { ExecutionHostPlatformFact } from './execution-host-platform-fact'

type HostFactsState = Pick<AppState, 'sshConnectionStates' | 'sshStateByEnvironment'>

type WorktreeHostFactsState = HostFactsState &
  Pick<
    AppState,
    | 'activeRepoId'
    | 'activeWorktreeId'
    | 'detectedWorktreesByRepo'
    | 'folderWorkspaces'
    | 'projectGroups'
    | 'projects'
    | 'repos'
    | 'settings'
    | 'worktreesByRepo'
  >

// Why: resolved at call time so the reason follows the active UI language.
const sshPlatformWithheld = (): string =>
  translate(
    'auto.lib.executionHostFacts.sshPlatformWithheld',
    'The SSH host has not reported its operating system yet. Connect to it and try again.'
  )
const runtimePlatformWithheld = (): string =>
  translate(
    'auto.lib.executionHostFacts.runtimePlatformWithheld',
    'The Orca server has not reported its operating system yet. Reconnect to it and try again.'
  )
const runtimePlatformUpdate = (): string =>
  translate(
    'auto.lib.executionHostFacts.runtimePlatformUpdate',
    'This Orca server does not report its operating system. Update the server to launch agents on it.'
  )
const hostUnresolvedWithheld = (): string =>
  translate(
    'auto.lib.executionHostFacts.hostUnresolvedWithheld',
    'Orca cannot tell which host owns this workspace yet.'
  )

function resolveLocalPlatform(
  projectRuntime: ProjectExecutionRuntimeResolution | undefined,
  workspacePath: string | null | undefined
): NodeJS.Platform {
  if (projectRuntime?.status === 'repair-required') {
    return projectRuntime.repair.preferredRuntime.kind === 'wsl' ? 'linux' : CLIENT_PLATFORM
  }
  if (projectRuntime?.status === 'resolved') {
    return projectRuntime.runtime.kind === 'wsl' ? 'linux' : CLIENT_PLATFORM
  }
  return workspacePath && isWslUncPath(workspacePath) ? 'linux' : CLIENT_PLATFORM
}

/** A paired server still being reached may yet report the facts a launch needs. */
function runtimeContactPending(statuses: RuntimeStatuses, environmentId: string | null): boolean {
  const entry = environmentId ? runtimeHostStatusEntry(statuses, environmentId) : undefined
  const contact = environmentId ? runtimeHostContactForEntry(entry) : null
  return (
    contact?.verdict === 'unverifiable' &&
    ['checking', 'transport-connecting'].includes(contact.reason)
  )
}

/** The host a terminal launch runs on, resolved from ownership alone; live facts are read separately. */
export type ExecutionHostTarget = {
  host: ParsedExecutionHost | null
  /** SSH target reached through a runtime host (`runtime:E` + target T). */
  nestedSshTargetId: string | null
  /** Runtime host owning an `ssh:T` workspace, when it is nested rather than direct. */
  sshOwnerEnvironmentId: string | null
}

export function resolveHostPlatform(
  state: HostFactsState,
  statuses: RuntimeStatuses,
  args: ExecutionHostTarget & {
    workspacePath: string | null | undefined
    projectRuntime: () => ProjectExecutionRuntimeResolution | undefined
  }
): ExecutionHostPlatformFact {
  if (args.host?.kind === 'local') {
    const platform = resolveLocalPlatform(args.projectRuntime(), args.workspacePath)
    return { kind: 'known', platform, hostKind: 'local' }
  }
  return resolveRemoteHostPlatform(state, statuses, args, args.workspacePath)
}

/**
 * Whether a terminal on this host waits only because its OS has not been reported yet while it is
 * still connecting or setting up. A local host always knows its OS, so it reads nothing.
 */
export function executionHostTerminalPending(
  state: HostFactsState,
  statuses: RuntimeStatuses,
  target: ExecutionHostTarget
): boolean {
  if (!target.host || target.host.kind === 'local') {
    return false
  }
  const fact = resolveRemoteHostPlatform(state, statuses, target, undefined)
  return fact.kind === 'withheld' && fact.pending === true
}

/** A remote host's OS, from that host's own connection and contact facts only. */
function resolveRemoteHostPlatform(
  state: HostFactsState,
  statuses: RuntimeStatuses,
  args: ExecutionHostTarget,
  workspacePath: string | null | undefined
): ExecutionHostPlatformFact {
  const { host } = args
  if (!host) {
    return { kind: 'withheld', reason: hostUnresolvedWithheld(), recovery: 'refreshProjects' }
  }
  const sshTargetId = host.kind === 'ssh' ? host.targetId : args.nestedSshTargetId
  if (sshTargetId) {
    const ownerEnvironmentId =
      host.kind === 'runtime' ? host.environmentId : args.sshOwnerEnvironmentId
    const sshState = ownerEnvironmentId
      ? state.sshStateByEnvironment.get(ownerEnvironmentId)?.connectionStates.get(sshTargetId)
      : state.sshConnectionStates.get(sshTargetId)
    return sshState?.remotePlatform
      ? { kind: 'known', platform: sshState.remotePlatform, hostKind: 'ssh' }
      : {
          kind: 'withheld',
          reason: sshPlatformWithheld(),
          recovery: sshState?.status === 'connected' ? 'sshUnavailable' : 'connectSsh',
          pending:
            ['connecting', 'reconnecting', 'deploying-relay'].includes(sshState?.status ?? '') ||
            sshState?.managedServer?.kind === 'setting-up' ||
            runtimeContactPending(statuses, ownerEnvironmentId)
        }
  }
  if (host.kind !== 'runtime') {
    return { kind: 'withheld', reason: hostUnresolvedWithheld(), recovery: 'refreshProjects' }
  }
  const status = lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, host.environmentId))
  const hostPlatform = status?.hostPlatform ?? relayedWslHostPlatform(host.environmentId)
  if (!hostPlatform) {
    const reason = status ? runtimePlatformUpdate() : runtimePlatformWithheld()
    return {
      kind: 'withheld',
      reason,
      recovery: status ? 'updateServer' : 'reconnectServer',
      pending: runtimeContactPending(statuses, host.environmentId)
    }
  }
  // Why: a WSL UNC workspace on a Windows server runs its agents inside that distro.
  const platform =
    hostPlatform === 'win32' && workspacePath && isWslUncPath(workspacePath)
      ? 'linux'
      : hostPlatform
  return {
    kind: 'known',
    platform,
    hostKind: 'runtime',
    ...(status?.terminalWindowsShell ? { terminalWindowsShell: status.terminalWindowsShell } : {}),
    ...(status?.gitBashAvailable !== undefined ? { gitBashAvailable: status.gitBashAvailable } : {})
  }
}

/** Read the repo owner’s execution platform; workspacePath refines it for host-local namespaces such as WSL, defaulting to repo path. */
export function resolveRepoExecutionHostPlatform(
  state: HostFactsState,
  statuses: RuntimeStatuses,
  repo: { connectionId?: string | null; executionHostId?: string | null; path: string },
  projectRuntime: () => ProjectExecutionRuntimeResolution | undefined,
  workspacePath: string | null | undefined = repo.path
): ExecutionHostPlatformFact {
  return resolveHostPlatform(state, statuses, {
    ...resolveRepoExecutionHostTarget(repo),
    workspacePath,
    projectRuntime
  })
}

export function resolveRepoExecutionHostTarget(repo: {
  connectionId?: string | null
  executionHostId?: string | null
}): ExecutionHostTarget {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return {
    host,
    nestedSshTargetId: host?.kind === 'runtime' ? repo.connectionId?.trim() || null : null,
    sshOwnerEnvironmentId: null
  }
}

export function resolveWorktreeExecutionHostPlatform(
  state: WorktreeHostFactsState,
  statuses: RuntimeStatuses,
  worktreeId: string,
  workspacePath: string | null | undefined,
  executionHostId?: ExecutionHostId
): ExecutionHostPlatformFact {
  return resolveHostPlatform(state, statuses, {
    // Why the routing default: an owner-less row launches where routing sends it, and a row-less
    // setup terminal on the focused default, so read that host.
    ...targetOnHost(
      state,
      worktreeId,
      getExecutionHostIdForWorktree(state, worktreeId),
      executionHostId
    ),
    workspacePath,
    projectRuntime: () => getLocalProjectExecutionRuntimeContext(state, worktreeId)
  })
}

/**
 * An existing workspace's terminal host, from its resource owner alone (ownership slices, never
 * settings or connection facts), for observers that must not re-derive on a focus change.
 */
export function resolveWorktreeResourceTarget(
  state: Omit<WorktreeHostFactsState, 'settings'>,
  worktreeId: string
): ExecutionHostTarget {
  return targetOnHost(state, worktreeId, getResourceExecutionHostIdForWorktree(state, worktreeId))
}

function targetOnHost(
  state: Omit<WorktreeHostFactsState, 'settings'>,
  worktreeId: string,
  hostId: string,
  executionHostId?: ExecutionHostId
): ExecutionHostTarget {
  const host = parseExecutionHostId(hostId)
  return {
    host,
    nestedSshTargetId:
      host?.kind === 'runtime'
        ? ((executionHostId
            ? getConnectionIdForWorktreeCopy(state, worktreeId, executionHostId)
            : getConnectionIdFromState(state, worktreeId)) ?? null)
        : null,
    sshOwnerEnvironmentId:
      host?.kind === 'ssh' ? runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId) : null
  }
}

export type KnownExecutionHostPlatform = Extract<ExecutionHostPlatformFact, { kind: 'known' }>

/** A caller's platform only refines a local launch (e.g. WSL); a remote host's own OS wins. */
export function refineLocalLaunchPlatform(
  fact: KnownExecutionHostPlatform,
  callerPlatform: NodeJS.Platform | undefined
): KnownExecutionHostPlatform {
  return fact.hostKind === 'local' && callerPlatform ? { ...fact, platform: callerPlatform } : fact
}

/** Preflight worktree-owner platform, then repo owner; undefined defers withheld-host errors to launch resolution. */
export function resolveRepoWorktreeLaunchPlatform(
  state: WorktreeHostFactsState,
  statuses: RuntimeStatuses,
  repo: { connectionId?: string | null; executionHostId?: string | null; path: string },
  worktree: {
    id: string
    path?: string | null
    hostId?: string | null
    runtimeOwnerEnvironmentId?: string | null
  }
): NodeJS.Platform | undefined {
  const fact = resolveRepoWorktreePlatformFact(state, statuses, repo, worktree)
  return fact.kind === 'known' ? fact.platform : undefined
}

function resolveRepoWorktreePlatformFact(
  state: WorktreeHostFactsState,
  statuses: RuntimeStatuses,
  repo: Parameters<typeof resolveRepoWorktreeLaunchPlatform>[2],
  worktree: Parameters<typeof resolveRepoWorktreeLaunchPlatform>[3]
): ExecutionHostPlatformFact {
  const repoHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const ownHost = parseExecutionHostId(worktree.hostId)
  // Why: a per-worktree host (e.g. a local checkout of a server project) outranks the repo's.
  const host = ownHost && ownHost.id !== repoHost?.id ? ownHost : repoHost
  const serverOwner =
    worktree.runtimeOwnerEnvironmentId?.trim() ||
    (repoHost?.kind === 'runtime' ? repoHost.environmentId : null)
  return resolveHostPlatform(state, statuses, {
    host,
    nestedSshTargetId:
      host?.kind === 'runtime' && host === repoHost ? repo.connectionId?.trim() || null : null,
    // Why: a server-projected SSH worktree is reached through that server's own connection.
    sshOwnerEnvironmentId: host?.kind === 'ssh' ? serverOwner : null,
    workspacePath: worktree.path ?? repo.path,
    projectRuntime: () => getLocalProjectExecutionRuntimeContext(state, worktree.id)
  })
}

export function requireExecutionHostPlatform(fact: ExecutionHostPlatformFact): NodeJS.Platform {
  if (fact.kind === 'withheld') {
    throw new Error(fact.reason)
  }
  return fact.platform
}

/** `terminalWindowsShell` is this client's setting, so a remote host uses only the shell it reported. */
export function resolveExecutionHostAgentStartupShell(
  fact: ExecutionHostPlatformFact,
  terminalWindowsShell: string | null | undefined,
  localGitBashAvailable: boolean | undefined = readLocalGitBashAvailability()
): AgentStartupShell | undefined {
  return fact.kind === 'known'
    ? resolveHostAgentStartupShell({
        platform: fact.platform,
        isRemote: fact.hostKind !== 'local',
        hostTerminalWindowsShell:
          fact.hostKind === 'local' ? terminalWindowsShell : fact.terminalWindowsShell,
        gitBashAvailable: fact.hostKind === 'local' ? localGitBashAvailable : fact.gitBashAvailable
      })
    : undefined
}
