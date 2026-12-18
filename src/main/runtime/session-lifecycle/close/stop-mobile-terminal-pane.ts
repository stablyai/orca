import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isProvenProcessExit } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export async function stopMobileTerminalPane(
  controller: RuntimePtyController | null,
  lookup: () => RuntimePtyWorktreeRecord | null,
  snapshotId: () => string | null | undefined,
  rendererOwned = false
): Promise<boolean> {
  const pty = lookup()
  const id = pty?.ptyId ?? snapshotId()
  if (!id) {
    return true
  }
  if (pty?.connectionId || parseAppSshPtyId(id)) {
    // Detached SSH close records a durable tombstone even when the relay is unreachable.
    if (pty || !rendererOwned) {
      controller?.kill(id)
    }
    return true
  }
  if (!pty) {
    // Snapshot IDs alone cannot authorize a kill or prove a missing pane's shell exited.
    const live = await controller?.probePtyLiveness?.(id).catch(() => null)
    return live === false && snapshotId() === id && !lookup()
  }
  if (!pty.connected && pty.lastExitCode != null && isProvenProcessExit(pty.lastExitCode)) {
    return true
  }
  const { ptyId, incarnationId } = pty
  const matches = (live: ReturnType<typeof lookup>) =>
    live?.ptyId === ptyId && live.incarnationId === incarnationId
  // A graceful stop can still be refused after startup resolves the owning daemon.
  const stopped = await controller?.stopIfCurrent?.(
    ptyId,
    () => matches(lookup()),
    incarnationId ?? undefined
  )
  const live = lookup()
  return !!stopped && (!live || matches(live))
}
