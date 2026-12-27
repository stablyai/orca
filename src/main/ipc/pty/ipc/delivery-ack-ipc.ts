import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import type {
  PtyDeliveryWriteOff,
  PtyRendererDeliveryHealthReply,
  PtyRendererDeliveryStateReport
} from '../../../../shared/terminal/pty/diagnostics/pty-renderer-delivery-health'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import { PTY_DELIVERY_HEAL_MIN_ACK_SILENCE_MS } from '../delivery/constants'
import { applyCumulativeAck, clearDeliveryResyncProbeForSlot } from '../delivery/accounting'
import { clearDispatcherReadyWatchdogForSlot } from '../delivery/flush'
import { resetWindowDeliveryForLifecycleReset } from '../delivery/lifecycle-reset'
import type { PtyIpcSession } from '../session'

export function installPtyDeliveryAckIpc(session: PtyIpcSession): void {
  const ipcMain = getPtyIpc()
  const { ptyWindowHolders } = session

  // Bound renderer delivery independently of provider/runtime ingestion.
  ipcMain.removeAllListeners('pty:ackData')
  ipcMain.on(
    'pty:ackData',
    (event, args: { id: string; charCount?: number; processedChars?: number }) => {
      if (typeof args?.id !== 'string' || !args.id) {
        return
      }
      const slot = ptyWindowHolders.resolveLiveSlot(args.id)
      if (!slot || event.sender !== slot.webContents) {
        return
      }
      const now = Date.now()
      session.lastAckReceivedAtMs = now
      slot.lastAckReceivedAtMs = now
      // A live ACK ends the prior silent diagnostic streak.
      slot.deliveryResyncUnansweredWarnLogged = false
      let acknowledged = 0
      if (typeof args.processedChars === 'number' && Number.isFinite(args.processedChars)) {
        acknowledged = applyCumulativeAck(session, args.id, Math.max(0, args.processedChars), slot)
      } else {
        // Hot reload can pair a legacy delta-ACK renderer with a newer main.
        const accounting = slot.deliveryAccountingByPty.get(args.id)
        const delta = Number.isFinite(args.charCount) ? Math.max(0, args.charCount ?? 0) : 0
        acknowledged = accounting
          ? applyCumulativeAck(session, args.id, accounting.ackedChars + delta, slot)
          : 0
      }
      tryGetProviderForPty(args.id)?.acknowledgeDataEvent(args.id, acknowledged)
      session.schedulePendingDataAfterCreditReport(acknowledged > 0)
    }
  )

  ipcMain.removeAllListeners('pty:deliveryResyncResponse')
  ipcMain.on(
    'pty:deliveryResyncResponse',
    (event, args: { requestId: number; processedCharsByPty: Record<string, number> }) => {
      const slot = ptyWindowHolders.resolveSlotForSender(event.sender)
      if (
        !slot ||
        slot.deliveryResyncOutstandingRequestId === null ||
        args?.requestId !== slot.deliveryResyncOutstandingRequestId
      ) {
        return
      }
      clearDeliveryResyncProbeForSlot(slot)
      slot.deliveryResyncUnansweredWarnLogged = false
      // Max-merge cumulative processed totals to repay debt from lost ACKs, scoped to PTYs held by this window.
      let creditedAny = false
      for (const [id, processedChars] of Object.entries(args.processedCharsByPty ?? {})) {
        if (
          typeof processedChars !== 'number' ||
          !Number.isFinite(processedChars) ||
          ptyWindowHolders.resolveSlot(id) !== slot
        ) {
          continue
        }
        const acknowledged = applyCumulativeAck(session, id, Math.max(0, processedChars), slot)
        if (acknowledged > 0) {
          creditedAny = true
          tryGetProviderForPty(id)?.acknowledgeDataEvent(id, acknowledged)
        }
      }
      session.schedulePendingDataAfterCreditReport(creditedAny)
    }
  )

  // Renderer invoke can survive broken push channels; use it for delivery resync and explicit repair.
  ipcMain.removeHandler('pty:reportRendererDeliveryState')
  ipcMain.handle(
    'pty:reportRendererDeliveryState',
    (event, args: PtyRendererDeliveryStateReport): PtyRendererDeliveryHealthReply => {
      const slot = ptyWindowHolders.resolveSlotForSender(event.sender)
      if (!slot) {
        return {
          inFlightTotalChars: 0,
          inFlightPtyCount: 0,
          msSinceLastAck: null
        }
      }
      // Merge cumulative totals before deciding whether lost delivery needs write-off.
      let creditedAny = false
      for (const [id, processedChars] of Object.entries(args?.processedCharsByPty ?? {})) {
        if (
          typeof processedChars !== 'number' ||
          !Number.isFinite(processedChars) ||
          ptyWindowHolders.resolveSlot(id) !== slot
        ) {
          continue
        }
        const acknowledged = applyCumulativeAck(session, id, Math.max(0, processedChars), slot)
        if (acknowledged > 0) {
          creditedAny = true
          tryGetProviderForPty(id)?.acknowledgeDataEvent(id, acknowledged)
        }
      }
      let writtenOff: PtyDeliveryWriteOff[] = []
      // Require main-observed ACK silence before allowing a caller to write off delivery.
      if (
        args?.heal === true &&
        slot.inFlightTotalChars > 0 &&
        (slot.lastAckReceivedAtMs === null ||
          Date.now() - slot.lastAckReceivedAtMs >= PTY_DELIVERY_HEAL_MIN_ACK_SILENCE_MS)
      ) {
        writtenOff = session.writeOffLostRendererDelivery(slot, args)
        creditedAny ||= writtenOff.length > 0
      }
      session.schedulePendingDataAfterCreditReport(creditedAny)
      let inFlightPtyCount = 0
      for (const accounting of slot.deliveryAccountingByPty.values()) {
        if (accounting.sentChars - accounting.ackedChars > 0) {
          inFlightPtyCount++
        }
      }
      return {
        inFlightTotalChars: slot.inFlightTotalChars,
        inFlightPtyCount,
        msSinceLastAck:
          slot.lastAckReceivedAtMs === null ? null : Date.now() - slot.lastAckReceivedAtMs,
        ...(writtenOff.length > 0 ? { writtenOff } : {})
      }
    }
  )

  // Hold sends until the replacement renderer confirms its data dispatcher exists.
  ipcMain.removeAllListeners('pty:rendererDispatcherReady')
  ipcMain.on('pty:rendererDispatcherReady', (event) => {
    // Reconcile clears accounting; reject dying-window or non-full-window handshakes.
    const slot = ptyWindowHolders.resolveSlotForSender(event.sender)
    if (!slot) {
      return
    }
    // A handshake on an open gate reveals missed lifecycle reset; clear stale debt for this window only.
    if (slot.dispatcherReady) {
      resetWindowDeliveryForLifecycleReset(session, slot)
    }
    clearDispatcherReadyWatchdogForSlot(slot)
    slot.dispatcherReady = true
    session.pendingData.reactivateBlocked()
    session.schedulePendingDataFlush(0)
  })
}
