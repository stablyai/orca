import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import '@/lib/workspace/ownership/connection-context'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { isWslShellOverride } from './paste/terminal-paste-runtime'
import {
  runtimeHostPlatform,
  sshTargetRemotePlatform
} from '../pty-transport/host-ownership/pty-owner-machine-platform'

type TerminalInputHostPlatformState = Pick<
  AppState,
  | 'repos'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'settings'
  | 'sshConnectionStates'
  | 'sshStateByEnvironment'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
>

type TerminalInputHostPlatformArgs = {
  clientPlatform: NodeJS.Platform
  state: TerminalInputHostPlatformState
  statuses: RuntimeStatuses
  worktreeId: string
  transport:
    | (Pick<PtyTransport, 'getConnectionId'> &
        Partial<
          Pick<
            PtyTransport,
            | 'getPtyId'
            | 'getRuntimeEnvironmentId'
            | 'getExecutionHostId'
            | 'getRemotePlatform'
            | 'getLocalSessionMetadata'
          >
        >)
    | null
}

/** Resolve the PTY host platform only when positively known; returns null for unverified SSH or remote runtimes. */
export function resolveKnownTerminalInputHostPlatform(
  args: TerminalInputHostPlatformArgs
): NodeJS.Platform | null {
  const authoritativePlatform = args.transport?.getRemotePlatform?.()
  if (authoritativePlatform) {
    return authoritativePlatform
  }
  const transportConnectionId = args.transport?.getConnectionId?.()
  const connectionId =
    transportConnectionId === undefined
      ? getConnectionIdFromState(args.state, args.worktreeId)
      : transportConnectionId
  if (connectionId) {
    return sshTargetRemotePlatform(args.state, connectionId, null)
  }

  // The live binding retains its spawn-time runtime even if workspace host selection changes.
  const ptyId = args.transport?.getPtyId?.() ?? null
  const runtimeEnvironmentId =
    args.transport?.getRuntimeEnvironmentId?.() ??
    (ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null)
  const transportExecutionHost = parseExecutionHostId(args.transport?.getExecutionHostId?.())
  if (runtimeEnvironmentId && transportExecutionHost?.kind === 'ssh') {
    return sshTargetRemotePlatform(
      args.state,
      transportExecutionHost.targetId,
      runtimeEnvironmentId
    )
  }
  if (runtimeEnvironmentId) {
    return runtimeHostPlatform(args.statuses, runtimeEnvironmentId)
  }
  const localSessionMetadata = args.transport?.getLocalSessionMetadata?.()
  if (ptyId !== null && localSessionMetadata != null) {
    const isWslSession =
      isWslUncPath(localSessionMetadata.cwd ?? '') ||
      isWslShellOverride(localSessionMetadata.shellOverride)
    return args.clientPlatform === 'win32' && isWslSession ? 'linux' : args.clientPlatform
  }

  const host = parseExecutionHostId(getExecutionHostIdForWorktree(args.state, args.worktreeId))
  if (host?.kind === 'ssh') {
    const ownerEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(args.state, args.worktreeId)
    return sshTargetRemotePlatform(args.state, host.targetId, ownerEnvironmentId)
  }
  if (host?.kind === 'runtime') {
    return runtimeHostPlatform(args.statuses, host.environmentId)
  }
  return args.clientPlatform
}

export function resolveTerminalInputHostPlatform(
  args: TerminalInputHostPlatformArgs
): NodeJS.Platform {
  const known = resolveKnownTerminalInputHostPlatform(args)
  if (known) {
    return known
  }
  // Why: only an SSH-owner report may enable Windows-specific input encoding; client OS is unrelated.
  const transportConnectionId = args.transport?.getConnectionId?.()
  const connectionId =
    transportConnectionId === undefined
      ? getConnectionIdFromState(args.state, args.worktreeId)
      : transportConnectionId
  if (connectionId) {
    return 'linux'
  }
  const ptyId = args.transport?.getPtyId?.() ?? null
  const runtimeEnvironmentId =
    args.transport?.getRuntimeEnvironmentId?.() ??
    (ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null)
  const transportExecutionHost = parseExecutionHostId(args.transport?.getExecutionHostId?.())
  if (runtimeEnvironmentId && transportExecutionHost?.kind === 'ssh') {
    return 'linux'
  }
  if (runtimeEnvironmentId) {
    return args.clientPlatform
  }
  const host = parseExecutionHostId(getExecutionHostIdForWorktree(args.state, args.worktreeId))
  if (host?.kind === 'ssh') {
    return 'linux'
  }
  return args.clientPlatform
}
