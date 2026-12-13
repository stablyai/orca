import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE } from '@/components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-shell'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { relayedWslHostPlatform } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { isWindowsAbsolutePathLike } from '../../../../../shared/file-access/cross-platform-path'
import { resolveHostAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { getHostShellForProjectRuntime } from '../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { localAgentHostPlatform } from '../../../../../shared/agent-launch/startup/agent-launch-runtime'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import type { AppState } from '@/store/types'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import type { AgentStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'

export type AgentResumeLaunchTarget = {
  platform: NodeJS.Platform
  /** OS that runs the agent; null when its remote host has not reported one. */
  agentHostPlatform: NodeJS.Platform | null
  /** undefined keeps the platform default: PowerShell on win32, POSIX elsewhere. */
  shell: AgentStartupShell | undefined
}

export type AgentResumeLaunchTargetArgs = {
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
  /** SSH connection owning the workspace, if any. */
  connectionId: string | null | undefined
  /** Pane/workspace execution owner; only a 'local' host is the one `terminalWindowsShell` describes. */
  executionHostId: string | null
  worktreePath: string | null | undefined
  terminalWindowsShell: string | null | undefined
  /** Per-tab Windows shell override, which beats the global setting at spawn time. */
  tabShellOverride?: string | null
  /** OS the SSH execution host reported; null/undefined when unknown. */
  remotePlatform?: NodeJS.Platform | null
  /** OS a paired Orca server reported; null/undefined when unknown. */
  runtimeHostPlatform?: NodeJS.Platform | null
  /** The Windows shell a paired server spawns its terminals in; null/undefined when unreported. */
  runtimeHostTerminalWindowsShell?: string | null
}

function isRemoteResumeTarget(args: AgentResumeLaunchTargetArgs): boolean {
  return Boolean(args.connectionId) || parseExecutionHostId(args.executionHostId)?.kind !== 'local'
}

/** The OS an SSH target reported, else null: a direct `ssh:` host, or one a paired server reaches. */
export function resolveSshHostReportedPlatform(
  state: Pick<AppState, 'sshConnectionStates' | 'sshStateByEnvironment'>,
  executionHostId: string | null,
  /** Paired server that owns the SSH target, when it is not this client's own connection. */
  sshOwnerEnvironmentId: string | null,
  /** A `runtime:` host's nested SSH target, which runs the command instead of the server. */
  nestedTargetId?: string | null
): NodeJS.Platform | null {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind === 'runtime' && nestedTargetId) {
    return (
      state.sshStateByEnvironment.get(host.environmentId)?.connectionStates.get(nestedTargetId)
        ?.remotePlatform ?? null
    )
  }
  if (host?.kind !== 'ssh') {
    return null
  }
  const sshState = sshOwnerEnvironmentId
    ? state.sshStateByEnvironment.get(sshOwnerEnvironmentId)?.connectionStates.get(host.targetId)
    : state.sshConnectionStates.get(host.targetId)
  return sshState?.remotePlatform ?? null
}

function lastRuntimeHostStatus(statuses: RuntimeStatuses, executionHostId: string | null) {
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime'
    ? lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, host.environmentId))
    : null
}

/** OS a paired Orca server last reported, for `runtime:` hosts only (a relayed WSL host's is Linux). */
export function resolveRuntimeHostReportedPlatform(
  statuses: RuntimeStatuses,
  executionHostId: string | null
): NodeJS.Platform | null {
  const host = parseExecutionHostId(executionHostId)
  return (
    lastRuntimeHostStatus(statuses, executionHostId)?.hostPlatform ??
    (host?.kind === 'runtime' ? relayedWslHostPlatform(host.environmentId) : null)
  )
}

/** The Windows shell a paired Orca server last reported for its terminals, for `runtime:` hosts only. */
export function resolveRuntimeHostTerminalWindowsShell(
  statuses: RuntimeStatuses,
  executionHostId: string | null
): string | null {
  return lastRuntimeHostStatus(statuses, executionHostId)?.terminalWindowsShell ?? null
}

/** The OS a remote host reported: SSH from its connection, a paired server from its status. */
function reportedRemotePlatform(args: AgentResumeLaunchTargetArgs): NodeJS.Platform | null {
  if (args.remotePlatform) {
    return args.remotePlatform
  }
  return !args.connectionId && parseExecutionHostId(args.executionHostId)?.kind === 'runtime'
    ? (args.runtimeHostPlatform ?? null)
    : null
}

function resolveResumeLaunchPlatform(args: AgentResumeLaunchTargetArgs): NodeJS.Platform {
  if (args.projectRuntime?.status === 'repair-required') {
    return args.projectRuntime.repair.preferredRuntime.kind === 'wsl'
      ? 'linux'
      : getRendererAppPlatform()
  }
  if (args.projectRuntime?.status === 'resolved' && args.projectRuntime.runtime.kind === 'wsl') {
    return 'linux'
  }
  const reported = reportedRemotePlatform(args)
  if (reported && isRemoteResumeTarget(args)) {
    // Why: a WSL UNC cwd on a Windows host still launches inside that distro.
    return reported === 'win32' && args.worktreePath && isWslUncPath(args.worktreePath)
      ? 'linux'
      : reported
  }
  const hostKind = parseExecutionHostId(args.executionHostId)?.kind
  // Why: an older server omits its OS, but a drive-letter workspace path still proves Windows.
  if (
    hostKind === 'runtime' &&
    !args.connectionId &&
    args.worktreePath &&
    isWindowsAbsolutePathLike(args.worktreePath) &&
    !isWslUncPath(args.worktreePath)
  ) {
    return 'win32'
  }
  // Why POSIX when a remote host has not reported its OS: such hosts are almost always POSIX, as launches assume.
  if (
    args.connectionId ||
    hostKind === 'ssh' ||
    hostKind === 'runtime' ||
    (args.worktreePath && isWslUncPath(args.worktreePath))
  ) {
    return 'linux'
  }
  return getRendererAppPlatform()
}

/** Quote for both host platform and live shell; typing PowerShell quotes into cmd.exe passes literal quotes that agent CLIs reject (#12320). */
function resolveResumeAgentHostPlatform(
  args: AgentResumeLaunchTargetArgs,
  platform: NodeJS.Platform
): NodeJS.Platform | null {
  // Why: a remote host that has not reported its OS may be Windows; leave it unknown.
  if (isRemoteResumeTarget(args)) {
    return reportedRemotePlatform(args) ? platform : null
  }
  // Why: a project runtime swaps a WSL shell setting for the host shell at spawn.
  return args.projectRuntime
    ? platform
    : localAgentHostPlatform(platform, args.tabShellOverride?.trim() || args.terminalWindowsShell)
}

export function resolveAgentResumeLaunchTarget(
  args: AgentResumeLaunchTargetArgs
): AgentResumeLaunchTarget {
  const platform = resolveResumeLaunchPlatform(args)
  const agentHostPlatform = resolveResumeAgentHostPlatform(args, platform)
  const isRemote = isRemoteResumeTarget(args)
  const spawnsInServerShell =
    !REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE &&
    parseExecutionHostId(args.executionHostId)?.kind === 'runtime'
  // Why: quote for the shell a Windows-host runtime actually spawns in place of a WSL choice.
  const localTabShell =
    !isRemote && args.projectRuntime?.status === 'resolved' && platform === 'win32'
      ? getHostShellForProjectRuntime(
          args.tabShellOverride?.trim() || undefined,
          args.terminalWindowsShell?.trim() || undefined
        )
      : args.tabShellOverride
  return {
    platform,
    agentHostPlatform,
    // Why: a remote host's own shell decides quoting; this client's setting describes only itself.
    shell: resolveHostAgentStartupShell({
      platform,
      isRemote,
      tabShellOverride: spawnsInServerShell ? null : localTabShell,
      hostTerminalWindowsShell: isRemote
        ? args.connectionId
          ? null
          : args.runtimeHostTerminalWindowsShell
        : args.terminalWindowsShell,
      // A paired server already reports its shell with a missing Git Bash resolved.
      gitBashAvailable: isRemote ? undefined : readLocalGitBashAvailability()
    })
  }
}
