import type { PtyCellSize } from '../../../../shared/terminal/pty/pty-cell-size'
import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { installTerminalViewAttributesIpc } from './terminal-view-attributes-ipc'
import { installPtyDeliveryAckIpc } from './delivery-ack-ipc'
import {
  consumeHiddenRendererPtyDropMemory,
  recordVisibleReportUnhideEpisode,
  setRendererPtyDeliveryInterest,
  shouldDropHiddenRendererPtyData,
  shouldVisibleViewRevealHiddenRendererPty
} from '../delivery/pty-hidden-delivery-gate'
import {
  tryGetProviderForPty,
  closeStartupQueryAuthorityForPty
} from '../../../providers/pty/registry'
import {
  activeRendererPtys,
  invalidatePendingPtyDrainPolicy,
  invalidatePendingPtyDrainPriority,
  ptySizes,
  rendererVisibilityKnownPtys,
  visibleRendererPtys,
  visibleRendererPtySince
} from '../delivery/visibility-state'
import { prioritizeRestore } from '../../../providers/pty/restore-priority'
import { mainDeliveryBreadcrumbs } from '../delivery/debug'
import {
  invalidateHiddenRendererPtyTail,
  revealHiddenRendererPty,
  updateHiddenRendererPtyClaim,
  type HiddenRendererPtyClaim
} from '../delivery/hidden-transition'
import { acknowledgePaintedColdRestore } from './painted-cold-restore-ack'
import type { PaintedRestoreAck } from '../../../../shared/terminal/replay/painted-restore-ack'
import type { PtyIpcSession } from '../session'

type PtyResizeArgs = { id: string; cols: number; rows: number; cell?: PtyCellSize }

export function installPtyResizeVisibilityIpc(session: PtyIpcSession): void {
  const ipcMain = getPtyIpc()
  const { runtime, ptyWindowHolders } = session

  // Fire-and-forget resize avoids an empty acknowledgement round trip.
  ipcMain.removeAllListeners('pty:resize')
  ipcMain.on('pty:resize', (event, args: PtyResizeArgs) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    // Fit overrides remeasure all panes; suppress the cascade so background full-width measurements cannot resize PTYs.
    if (runtime?.parts.views.isResizeSuppressed()) {
      return
    }
    // Enforce viewer-owned geometry in main too; renderer presence state lags by one IPC hop.
    const mobileOwnsResize =
      runtime?.parts.views.getDriver(args.id).kind === 'mobile' ||
      !!runtime?.parts.views.getTerminalFitOverride(args.id)
    const remoteDesktopOwnsResize =
      runtime?.parts.views.isRemoteDesktopResizeDriven(args.id) === true
    if (mobileOwnsResize || remoteDesktopOwnsResize) {
      if (remoteDesktopOwnsResize) {
        runtime?.parts.views.recordRemoteDesktopHostReclaimTarget(args.id, args.cols, args.rows)
      }
      return
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider) {
      return
    }
    const previousSize = ptySizes.get(args.id)
    try {
      provider.resize(args.id, args.cols, args.rows, args.cell)
    } catch {
      return
    }
    ptySizes.set(args.id, { cols: args.cols, rows: args.rows })
    if (previousSize && (previousSize.cols !== args.cols || previousSize.rows !== args.rows)) {
      invalidateHiddenRendererPtyTail(session, args.id)
    }
    runtime?.parts.views.onExternalPtyResize(args.id, args.cols, args.rows)
  })

  // Measurement-only reports update desktop restore geometry while viewer-owned resizing is blocked.
  ipcMain.removeAllListeners('pty:reportGeometry')
  ipcMain.on('pty:reportGeometry', (event, args: { id: string; cols: number; rows: number }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    runtime?.parts.views.recordRendererGeometry(args.id, args.cols, args.rows)
  })

  // Painted-restore acknowledgement clears daemon cold-restore cache without a response.
  ipcMain.removeAllListeners('pty:ackColdRestore')
  ipcMain.on('pty:ackColdRestore', (event, args: Partial<PaintedRestoreAck> | undefined) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    acknowledgePaintedColdRestore(args, (pane, ptyId) =>
      Boolean(runtime?.parts.restoredPanes.isRestoredPaneBoundTo(pane, ptyId))
    )
  })

  // Snapshot requests may outlive their pane; retire drop memory only after painted restore (#15504).
  ipcMain.removeAllListeners('pty:hiddenOutputRestoreApplied')
  ipcMain.on(
    'pty:hiddenOutputRestoreApplied',
    (event, args: { id?: unknown; hiddenDropEpisode?: unknown }) => {
      if (
        typeof args?.id !== 'string' ||
        !args.id ||
        !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
      ) {
        return
      }
      const episode =
        typeof args.hiddenDropEpisode === 'number' ? args.hiddenDropEpisode : undefined
      consumeHiddenRendererPtyDropMemory(args.id, episode)
    }
  )

  installPtyDeliveryAckIpc(session)

  ipcMain.removeAllListeners('pty:setActiveRendererPty')
  ipcMain.on('pty:setActiveRendererPty', (event, args: { id: string; active: boolean }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    // Active panes get scheduling priority; inactive ingestion, state and notifications continue.
    if (args.active) {
      if (activeRendererPtys.has(args.id)) {
        return
      }
      activeRendererPtys.add(args.id)
    } else if (!activeRendererPtys.delete(args.id)) {
      return
    }
    invalidatePendingPtyDrainPriority(args.id)
  })

  ipcMain.removeAllListeners('pty:setRendererPtyVisible')
  ipcMain.on('pty:setRendererPtyVisible', (event, args: { id: string; visible: boolean }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    // Preserve hidden-at-production origin through batching even if visibility changes before flush.
    rendererVisibilityKnownPtys.add(args.id)
    if (args.visible) {
      if (!visibleRendererPtys.has(args.id)) {
        visibleRendererPtySince.set(args.id, performance.now())
      }
      visibleRendererPtys.add(args.id)
      closeStartupQueryAuthorityForPty(args.id)
      // Panes release main's runtime mark only on their own claim release or first gate sync; a pane
      // that synced before the mark, or never syncs the gate, would leave it stuck (#43972).
      if (shouldVisibleViewRevealHiddenRendererPty(args.id)) {
        mainDeliveryBreadcrumbs.record('visible-gate-unmark', {
          id: redactPtyIdForDiagnostics(args.id)
        })
        const episode = revealHiddenRendererPty(session, args.id, 'visibility-report')
        if (episode !== undefined) {
          recordVisibleReportUnhideEpisode(args.id, episode)
        }
        return
      }
    } else {
      visibleRendererPtys.delete(args.id)
      visibleRendererPtySince.delete(args.id)
    }
    session.syncPtyBackgroundedDelivery(args.id, 'visibility-report')
  })

  ipcMain.removeAllListeners('pty:prioritizeRestore')
  ipcMain.on('pty:prioritizeRestore', (event, id: unknown) => {
    if (typeof id === 'string' && ptyWindowHolders.isHoldingWindowEvent(event, id)) {
      prioritizeRestore(id)
    }
  })

  ipcMain.removeAllListeners('pty:setHiddenRendererPty')
  ipcMain.on('pty:setHiddenRendererPty', (event, args: HiddenRendererPtyClaim) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    updateHiddenRendererPtyClaim(session, args)
  })

  installTerminalViewAttributesIpc(session)

  ipcMain.removeAllListeners('pty:setPtyDeliveryInterest')
  ipcMain.on('pty:setPtyDeliveryInterest', (event, args: { id: string; interested: boolean }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    // Raw-byte interests bypass hidden gating without changing daemon pacing during interest churn.
    const settings = session.getSettings?.()
    const wasDroppable = shouldDropHiddenRendererPtyData(args.id, settings)
    setRendererPtyDeliveryInterest(args.id, args.interested === true)
    if (wasDroppable !== shouldDropHiddenRendererPtyData(args.id, settings)) {
      invalidatePendingPtyDrainPolicy(args.id)
    }
  })

  ipcMain.removeAllListeners('pty:signal')
  ipcMain.on('pty:signal', (event, args: { id: string; signal: string }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    tryGetProviderForPty(args.id)
      ?.sendSignal(args.id, args.signal)
      .catch(() => {})
  })

  ipcMain.removeAllListeners('pty:clearBuffer')
  ipcMain.on('pty:clearBuffer', (event, args: { id: string }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    // The cleared model no longer matches a view that replays pre-clear bytes.
    invalidateHiddenRendererPtyTail(session, args.id)
    // Clear provider-side state so prompt repaint cannot reuse a stale cursor row.
    tryGetProviderForPty(args.id)
      ?.clearBuffer(args.id)
      .catch(() => {})
    runtime?.parts.screens.clearHeadlessTerminalBuffer(args.id).catch(() => {})
  })

  ipcMain.removeAllListeners('pty:resetInputModes')
  ipcMain.on('pty:resetInputModes', (event, args: { id: string }) => {
    if (
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    invalidateHiddenRendererPtyTail(session, args.id)
    // Older daemon/relay rejection leaves its model modes until reattach.
    tryGetProviderForPty(args.id)
      ?.resetInputModes(args.id)
      .catch(() => {})
    runtime?.parts.screens.resetHeadlessTerminalInputModes(args.id).catch(() => {})
  })
}
