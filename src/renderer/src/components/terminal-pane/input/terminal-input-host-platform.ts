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

type TerminalInputHostPlatformEvidence = {
  /** Null until the SSH target or paired server reports its OS. */
  known: NodeJS.Platform | null
  /** `known`, or the platform assumed while it is unreported. */
  effective: NodeJS.Platform
}

function platformEvidence(
  known: NodeJS.Platform | null,
  assumed: NodeJS.Platform
): TerminalInputHostPlatformEvidence {
  return { known, effective: known ?? assumed }
}

export function resolveTerminalInputHostPlatform(
  args: TerminalInputHostPlatformArgs
): NodeJS.Platform {
  return resolveTerminalInputHostPlatformEvidence(args).effective
}

export function resolveTerminalInputHostPlatformEvidence(
  args: TerminalInputHostPlatformArgs
): TerminalInputHostPlatformEvidence {
  const authoritativePlatform = args.transport?.getRemotePlatform?.()
  if (authoritativePlatform) {
    return platformEvidence(authoritativePlatform, authoritativePlatform)
  }
  const transportConnectionId = args.transport?.getConnectionId?.()
  const connectionId =
    transportConnectionId === undefined
      ? getConnectionIdFromState(args.state, args.worktreeId)
      : transportConnectionId
  if (connectionId) {
    // Why: only an SSH-owner report may enable Windows-specific input encoding; client OS is unrelated.
    return platformEvidence(sshTargetRemotePlatform(args.state, connectionId, null), 'linux')
  }

  // The live binding retains its spawn-time runtime even if workspace host selection changes.
  const ptyId = args.transport?.getPtyId?.() ?? null
  const runtimeEnvironmentId =
    args.transport?.getRuntimeEnvironmentId?.() ??
    (ptyId ? getRemoteRuntimePtyEnvironmentId(ptyId) : null)
  const transportExecutionHost = parseExecutionHostId(args.transport?.getExecutionHostId?.())
  if (runtimeEnvironmentId && transportExecutionHost?.kind === 'ssh') {
    return platformEvidence(
      sshTargetRemotePlatform(args.state, transportExecutionHost.targetId, runtimeEnvironmentId),
      'linux'
    )
  }
  if (runtimeEnvironmentId) {
    return platformEvidence(
      runtimeHostPlatform(args.statuses, runtimeEnvironmentId),
      args.clientPlatform
    )
  }
  const localSessionMetadata = args.transport?.getLocalSessionMetadata?.()
  if (ptyId !== null && localSessionMetadata != null) {
    const isWslSession =
      isWslUncPath(localSessionMetadata.cwd ?? '') ||
      isWslShellOverride(localSessionMetadata.shellOverride)
    const localPlatform =
      args.clientPlatform === 'win32' && isWslSession ? 'linux' : args.clientPlatform
    return platformEvidence(localPlatform, localPlatform)
  }

  const host = parseExecutionHostId(getExecutionHostIdForWorktree(args.state, args.worktreeId))
  if (host?.kind === 'ssh') {
    const ownerEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(args.state, args.worktreeId)
    return platformEvidence(
      sshTargetRemotePlatform(args.state, host.targetId, ownerEnvironmentId),
      'linux'
    )
  }
  if (host?.kind === 'runtime') {
    return platformEvidence(
      runtimeHostPlatform(args.statuses, host.environmentId),
      args.clientPlatform
    )
  }
  return platformEvidence(args.clientPlatform, args.clientPlatform)
}
