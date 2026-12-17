import type { IpcMainInvokeEvent } from 'electron'
import { ptyIdOfKillTarget } from '../../../memory/teammate-resource-usage'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { capturePtyTarget } from '../input-queue'

export function captureKillAuthority(
  holders: PtyWindowHolderRegistry | undefined,
  event: IpcMainInvokeEvent,
  id: string | undefined,
  channel: 'pty:kill' | 'pty:killFenced'
) {
  // A Resource Manager handle is only valid while its teammate PTY is sampled.
  const target = channel === 'pty:kill' && typeof id === 'string' ? ptyIdOfKillTarget(id) : id
  const slot = holders?.resolveSlotForSender(event.sender)
  if (slot === null) {
    return 'unsupported'
  }
  const generation = slot?.documentGeneration
  const allowed = () =>
    !holders || !target || holders.isHoldingOrUnheldFullWindowEvent(event, target)
  if (!allowed()) {
    return 'attached'
  }
  const current = typeof target === 'string' && target ? capturePtyTarget(target) : undefined
  return {
    target,
    valid: () => slot?.documentGeneration === generation && allowed() && (current?.() ?? true)
  }
}
