import type { IpcMainInvokeEvent } from 'electron'
import { ptyIdOfKillTarget } from '../../../memory/teammate-resource-usage'
import type { PtyKillIpcDeps } from './renderer-kill'
import type { PtyInputQueue } from '../input-queue'
import { hasAttachedPtyIdentity } from '../provider/restored-shutdown'
import { resolvePtyExecutionHost } from '../provider/registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

export function captureKillAuthority(
  {
    ptyWindowHolders: holders,
    getLocalPtyProviderStartupPromise
  }: Pick<PtyKillIpcDeps, 'ptyWindowHolders' | 'getLocalPtyProviderStartupPromise'>,
  inputQueue: PtyInputQueue,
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
    !hasAttachedPtyIdentity(target) &&
    resolvePtyExecutionHost(target) === LOCAL_EXECUTION_HOST_ID
  const handoff =
    restored && channel === 'pty:kill' ? getLocalPtyProviderStartupPromise() : undefined
  const watch =
    typeof target === 'string' && target ? inputQueue.watchControl(target, handoff) : undefined
  return {
    target,
    restored,
    handoff,
    release: watch?.release,
    valid: () =>
      slot === holders?.resolveSlotForSender(event.sender) &&
      slot?.documentGeneration === generation &&
      allowed() &&
      (watch?.current() ?? true)
  }
}
