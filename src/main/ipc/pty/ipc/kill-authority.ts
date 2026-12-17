import type { IpcMainInvokeEvent } from 'electron'
import { ptyIdOfKillTarget } from '../../../memory/teammate-resource-usage'
import type { PtyKillIpcDeps } from './renderer-kill'
import { capturePtyControlTarget } from '../provider/control-target'
import { savedPtyIncarnation } from '../provider/restored-shutdown'
import { ptyOwnership } from '../provider/ownership-state'
import { resolvePtyExecutionHost } from '../provider/registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

export function captureKillAuthority(
  {
    ptyWindowHolders: holders,
    store,
    getLocalPtyProviderStartupPromise
  }: Pick<PtyKillIpcDeps, 'ptyWindowHolders' | 'store' | 'getLocalPtyProviderStartupPromise'>,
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
  const restored =
    typeof target === 'string' &&
    !ptyOwnership.has(target) &&
    resolvePtyExecutionHost(target) === LOCAL_EXECUTION_HOST_ID
  const saved = restored ? savedPtyIncarnation(target, store) : undefined
  const handoff =
    restored && channel === 'pty:kill' ? getLocalPtyProviderStartupPromise() : undefined
  const current =
    typeof target === 'string' && target ? capturePtyControlTarget(target, handoff) : undefined
  return {
    target,
    restored,
    handoff,
    valid: () =>
      slot === holders?.resolveSlotForSender(event.sender) &&
      slot?.documentGeneration === generation &&
      allowed() &&
      (!restored || saved === savedPtyIncarnation(target, store)) &&
      (current?.() ?? true)
  }
}
