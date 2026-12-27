import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'

export type WorktreePtyHostFence = {
  /** `null` is this machine; ABSENT is no fence at all, so every host matches. */
  resolvedConnectionId?: string | null
  resolvedRuntimeEnvironmentId?: string
}

/** Structured teardown reuses this fence type, deliberately narrowing an absent fence to local at its call site. */
export function worktreePtyBelongsToHost(
  ptyId: string,
  connectionId: string | null | undefined,
  fence: WorktreePtyHostFence
): boolean {
  if (fence.resolvedRuntimeEnvironmentId !== undefined) {
    return ptyId.startsWith(`remote:${encodeURIComponent(fence.resolvedRuntimeEnvironmentId)}@@`)
  }
  const target = fence.resolvedConnectionId
  if (target === undefined) {
    return true
  }
  if (isRemoteRuntimePtyId(ptyId) || (connectionId != null && connectionId !== target)) {
    return false
  }
  // A bound pane can name its SSH owner before the runtime has registered the PTY.
  if (ptyId.startsWith('ssh:')) {
    return target !== null && parseAppSshPtyId(ptyId)?.connectionId === target
  }
  return (connectionId ?? null) === target
}
