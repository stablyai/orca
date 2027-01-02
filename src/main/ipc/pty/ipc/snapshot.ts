import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyMainBufferSnapshot } from '#shared/terminal/replay/pty-main-buffer-snapshot'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import { providerSnapshotRequiredPtys } from '../../../pty/delivery/visibility-state'
import type { PtyPendingDataDrainQueue } from '../../../pty/delivery/pty-pending-data-drain-queue'
import {
  getPtyRendererDeliveryDebugSnapshot,
  installPowerSignalBreadcrumbs,
  resetPtyRendererDeliveryDebug,
  type PtyRendererDeliveryDebugSnapshot
} from '../../../pty/delivery/debug'

function normalizeSnapshotScrollbackRows(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.max(0, Math.min(50_000, Math.floor(value)))
}

export function installPtySnapshotIpcHandlers(deps: {
  runtime?: OrcaRuntimeService
  pendingData: PtyPendingDataDrainQueue
}): void {
  const ipcMain = getPtyIpc()
  const { runtime, pendingData } = deps

  ipcMain.handle(
    'pty:getMainBufferSnapshot',
    async (
      _event,
      args: { id?: unknown; opts?: { scrollbackRows?: unknown } }
    ): Promise<PtyMainBufferSnapshot | null> => {
      if (!runtime || typeof args?.id !== 'string' || args.id.length === 0) {
        return null
      }
      const scrollbackRows = normalizeSnapshotScrollbackRows(args.opts?.scrollbackRows)
      try {
        const runtimeSeqBeforeSnapshot = runtime.parts.output.getPtyOutputSequence(args.id)
        const sentBeforeSnapshot = pendingData.get(args.id)?.startSeq ?? runtimeSeqBeforeSnapshot
        const providerSnapshotRequired = providerSnapshotRequiredPtys.has(args.id)
        const providerSnapshot = providerSnapshotRequired
          ? await tryGetProviderForPty(args.id)?.getBufferSnapshot?.(args.id, {
              scrollbackRows
            })
          : null
        // Main's retained tail cannot replace full history after a data gap.
        if (providerSnapshotRequired && !providerSnapshot) {
          return null
        }
        const { screens } = runtime.parts
        let image =
          providerSnapshot ??
          (await screens.serializeHiddenOutputRecoveryBuffer(args.id, { scrollbackRows }))
        // A capture still running for an earlier reader misses output the pane already shows.
        if (!providerSnapshot && image?.seq !== undefined && image.seq < sentBeforeSnapshot) {
          image = await screens.serializeHiddenOutputRecoveryBuffer(args.id, { scrollbackRows })
        }
        if (!image) {
          return null
        }
        // Images drop OSC palette mutations whatever their source; main's model also tracks theme pushes (#58726).
        const colorState = runtime.parts.screens.readHeadlessTerminalColorState(
          args.id,
          runtimeSeqBeforeSnapshot
        )
        const snapshot = colorState ? { ...image, colorState } : image
        if (typeof snapshot.seq !== 'number') {
          return snapshot
        }
        // Include the pending-queue boundary so restore deduplication cannot swallow unseen live chunks.
        const pending = pendingData.get(args.id)
        if (pending && typeof pending.startSeq !== 'number') {
          return snapshot
        }
        // Runtime recovery can return a provider snapshot ahead of main's stream; floor with
        // runtimeSeqBeforeSnapshot so the renderer keeps its dedup baseline for undelivered bytes.
        return {
          ...snapshot,
          pendingDeliveryStartSeq: Math.min(
            pending?.startSeq ?? runtimeSeqBeforeSnapshot,
            runtimeSeqBeforeSnapshot,
            snapshot.seq
          )
        }
      } catch {
        return null
      }
    }
  )

  ipcMain.handle(
    'pty:getPlaceholderImages',
    async (
      _event,
      args: { id?: unknown; imageIds?: unknown; screen?: unknown; paintedSeq?: unknown }
    ): Promise<string[]> => {
      if (!runtime || typeof args?.id !== 'string' || !Array.isArray(args.imageIds)) {
        return []
      }
      return runtime.parts.screens.readPlaceholderImageCommands(
        args.id,
        new Set(args.imageIds.filter((imageId) => Number.isInteger(imageId))),
        args.screen === 'alternate' ? 'alternate' : 'normal',
        typeof args.paintedSeq === 'number' ? args.paintedSeq : undefined
      )
    }
  )

  // Restore title only; replay must not repeat historical attention effects.
  ipcMain.handle('pty:sideEffectSnapshot', (_event, args: { id: string }) => {
    if (!runtime || typeof args?.id !== 'string' || args.id.length === 0) {
      return null
    }
    return runtime.parts.output.getTerminalSideEffectSnapshot(args.id)
  })

  installPowerSignalBreadcrumbs()
  ipcMain.handle('pty:getRendererDeliveryDebugSnapshot', (): PtyRendererDeliveryDebugSnapshot => {
    return getPtyRendererDeliveryDebugSnapshot()
  })
  ipcMain.handle('pty:resetRendererDeliveryDebug', (): void => {
    resetPtyRendererDeliveryDebug()
  })
}
