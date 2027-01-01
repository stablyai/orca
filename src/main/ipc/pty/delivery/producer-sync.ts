import { recordDaemonStreamBacklogEvent } from '../../../daemon/transport/stream/daemon-stream-backlog-probe'
import {
  isRendererRetainingGraphics,
  isRuntimeOwnedHiddenRendererPty
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import {
  PRODUCER_FLOW_CONTROL_ENABLED,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from '../../../pty/delivery/visibility-state'
import type { PtyIpcSession } from '../session'
import { pendingPtyDataLength } from '../../../pty/delivery/pending-pty-chunks'

export function updateProducerFlowControl(session: PtyIpcSession, id: string): void {
  if (!PRODUCER_FLOW_CONTROL_ENABLED) {
    return
  }
  const pending = session.pendingData.get(id)
  session.producerFlowControl.update(id, pending ? pendingPtyDataLength(pending) : 0)
}

export function syncPtyBackgroundedDelivery(
  session: PtyIpcSession,
  id: string,
  caller: string
): void {
  // Runtime spawns have no visibility reporter; pace them as hidden unless a renderer reports visible.
  const knownHidden =
    session.rendererPtyIsKnownHidden(id) ||
    (isRuntimeOwnedHiddenRendererPty(id) && !visibleRendererPtys.has(id))
  const background =
    knownHidden &&
    !isRendererRetainingGraphics(id) &&
    !(session.runtime?.parts.views.hasRawTerminalViewSubscriber(id) ?? false)
  if (session.backgroundedDeliverySyncByPty.get(id) === background) {
    return
  }
  const provider = tryGetProviderForPty(id)
  if (!provider?.setPtyBackgrounded) {
    return
  }
  recordDaemonStreamBacklogEvent('mainBackgroundSync', {
    sessionIdSuffix: id.slice(-10),
    background,
    caller,
    known: rendererVisibilityKnownPtys.has(id),
    visible: visibleRendererPtys.has(id)
  })
  const previous = session.backgroundedDeliverySyncByPty.get(id)
  session.backgroundedDeliverySyncByPty.set(id, background)
  try {
    provider.setPtyBackgrounded(id, background)
  } catch (error) {
    // Roll back failed provider changes so later syncs retry instead of trusting an unapplied state.
    if (previous === undefined) {
      session.backgroundedDeliverySyncByPty.delete(id)
    } else {
      session.backgroundedDeliverySyncByPty.set(id, previous)
    }
    console.error('[pty] setPtyBackgrounded failed; delivery sync state rolled back', error)
  }
}

export function resyncBackgroundedDeliveriesAfterGateReset(session: PtyIpcSession): void {
  for (const id of session.backgroundedDeliverySyncByPty.keys()) {
    syncPtyBackgroundedDelivery(session, id, 'gate-reset')
  }
}
