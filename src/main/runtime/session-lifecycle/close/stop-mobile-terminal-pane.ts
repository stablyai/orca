import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isProvenProcessExit } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export async function stopMobileTerminalPane(
  controller: RuntimePtyController | null,
  lookup: () => RuntimePtyWorktreeRecord | null,
  dormantId: () => string | null | undefined
): Promise<boolean> {
  const pty = lookup()
  if (!pty || pty.connectionId) {
    // Detached SSH close records a durable tombstone even when the relay is unreachable.
    const id = pty?.ptyId ?? dormantId()
    if (id && (pty || parseAppSshPtyId(id))) {
      controller?.kill(id)
    }
    return true
  }
  if (!pty.connected && pty.lastExitCode != null && isProvenProcessExit(pty.lastExitCode)) {
    return true
  }
  const { ptyId, incarnationId } = pty
  const matches = (live: ReturnType<typeof lookup>) =>
    live?.ptyId === ptyId && live.incarnationId === incarnationId
  // A graceful stop can still be refused after startup resolves the owning daemon.
  const stopped = await (controller?.stopIfCurrent?.(ptyId, () => matches(lookup())) ??
    controller?.kill(ptyId))
  const live = lookup()
  return !!stopped && (!live || matches(live))
}
