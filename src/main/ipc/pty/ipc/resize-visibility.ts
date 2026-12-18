import type { IpcMainEvent } from 'electron'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { dispatchRoutedPtyControl } from '../provider/routed-control'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { installPtyRendererGeometry } from './renderer-geometry'
import { getPtyIpc } from '../pty-host-bindings'
import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { installPtyDeliveryAckIpc } from './delivery-ack-ipc'
import {
  consumeHiddenRendererPtyDropMemory,
  recordVisibleReportUnhideEpisode,
  setRendererPtyDeliveryInterest,
  shouldDropHiddenRendererPtyData,
  shouldVisibleViewRevealHiddenRendererPty
} from '../delivery/pty-hidden-delivery-gate'
import { resolvePtyExecutionHost, closeStartupQueryAuthorityForPty } from '../provider/registry'
import {
  activeRendererPtys,
  invalidatePendingPtyDrainPolicy,
  invalidatePendingPtyDrainPriority,
  rendererVisibilityKnownPtys,
  visibleRendererPtys,
  visibleRendererPtySince
} from '../delivery/visibility-state'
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

export function installPtyResizeVisibilityIpc(
  session: PtyIpcSession,
  geometryInstalled = false,
  getStartup?: PtyRuntimeControllerDeps['getLocalPtyProviderStartupPromise']
): void {
  if (!geometryInstalled) {
    installPtyRendererGeometry(session, (id) => invalidateHiddenRendererPtyTail(session, id))
  }
  const ipcMain = getPtyIpc()
  const { runtime, ptyWindowHolders } = session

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
      Boolean(runtime?.isRestoredPaneBoundTo(pane, ptyId))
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

  async function control(
    event: IpcMainEvent,
    id: string,
    dispatch: (provider: IPtyProvider) => void | Promise<void>
  ): Promise<void> {
    if (typeof id !== 'string' || !id) {
      return
    }
    const slot = ptyWindowHolders.resolveLiveSlot(id)
    if (!slot || slot.webContents !== event.sender) {
      return
    }
    const generation = slot.documentGeneration
    const startup = getStartup?.(resolvePtyExecutionHost(id))
    const { current, release } = session.inputQueue.watchControl(id, startup)
    try {
      if (startup) {
        await startup
      }
      await dispatchRoutedPtyControl(
        id,
        session.store,
        () =>
          slot.documentGeneration === generation &&
          ptyWindowHolders.resolveLiveSlot(id) === slot &&
          current(),
        dispatch
      )
    } finally {
      release()
    }
  }

  ipcMain.removeAllListeners('pty:signal')
  ipcMain.on('pty:signal', (event, args: { id: string; signal: string }) => {
    void control(event, args?.id, (provider) => provider.sendSignal(args.id, args.signal)).catch(
      () => {}
    )
  })

  ipcMain.removeAllListeners('pty:clearBuffer')
  ipcMain.on('pty:clearBuffer', (event, args: { id: string }) => {
    void control(event, args?.id, (provider) => {
      invalidateHiddenRendererPtyTail(session, args.id)
      provider.clearBuffer(args.id).catch(() => {})
      runtime?.clearHeadlessTerminalBuffer(args.id).catch(() => {})
    }).catch(() => {})
  })

  ipcMain.removeAllListeners('pty:resetInputModes')
  ipcMain.on('pty:resetInputModes', (event, args: { id: string }) => {
    void control(event, args?.id, (provider) => {
      invalidateHiddenRendererPtyTail(session, args.id)
      provider.resetInputModes(args.id).catch(() => {})
      runtime?.resetHeadlessTerminalInputModes(args.id).catch(() => {})
    }).catch(() => {})
  })
}
