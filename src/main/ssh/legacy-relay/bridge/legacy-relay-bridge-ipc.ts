/**
 * The bridge's own IPC channels; the desktop adapter for the legacy relay bridge.
 * COMPAT(legacy-relay-bridge): revisit 2027-01-15.
 */
import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { LEGACY_RELAY_BRIDGE_CHANNELS as CHANNELS } from '../../../../shared/remote-runtime/relay/legacy-relay-bridge-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  isLegacyRelayBridgedPty,
  loadedLegacyRelayBridge,
  loadLegacyRelayBridge
} from './legacy-relay-bridge-loaded'
import { LegacyRelayReattachRepaint } from './legacy-relay-reattach-repaint'

const PtyIdSchema = lazyZodSchema(() => z.string().min(1).max(4096))
const SizeSchema = lazyZodSchema(() => z.number().int().positive().max(10_000))
const PaneArgsSchema = lazyZodSchema(() => z.object({ ptyId: PtyIdSchema }))
const DetachArgsSchema = lazyZodSchema(() =>
  z.object({ ptyId: PtyIdSchema, acquisitionId: z.number().int() })
)
const AttachArgsSchema = lazyZodSchema(() =>
  z.object({ ptyId: PtyIdSchema, replayInStream: z.boolean().optional() })
)
const WriteArgsSchema = lazyZodSchema(() => z.object({ ptyId: PtyIdSchema, data: z.string() }))
const PausedArgsSchema = lazyZodSchema(() =>
  z.object({
    ptyId: PtyIdSchema,
    paused: z.boolean(),
    replayNeeded: z.boolean().optional()
  })
)
const ResizeArgsSchema = lazyZodSchema(() =>
  z.object({ ptyId: PtyIdSchema, cols: SizeSchema, rows: SizeSchema })
)

// Viewers attach here, so each reattach asks the program to redraw over the raw replay tail.
const reattachRepaint = new LegacyRelayReattachRepaint(
  (ptyId, cols, rows) => loadedLegacyRelayBridge()?.resizeLegacyRelayPane(ptyId, cols, rows),
  isLegacyRelayBridgedPty
)

export function registerLegacyRelayBridgeIpc(args: {
  runtime?: () => OrcaRuntimeService | null
}): void {
  const runtime = args.runtime
  ipcMain.removeHandler(CHANNELS.listPanes)
  ipcMain.removeHandler(CHANNELS.attach)
  ipcMain.removeHandler(CHANNELS.close)
  for (const channel of [
    CHANNELS.write,
    CHANNELS.resize,
    CHANNELS.setOutputPaused,
    CHANNELS.detach
  ]) {
    ipcMain.removeAllListeners(channel)
  }
  ipcMain.handle(
    CHANNELS.listPanes,
    () => loadedLegacyRelayBridge()?.legacyRelayBridgedPanes() ?? []
  )
  ipcMain.handle(CHANNELS.attach, async (_event, payload: unknown) => {
    const args = AttachArgsSchema.safeParse(payload)
    if (!args.success) {
      return { status: 'not-bridged' }
    }
    const { attachLegacyRelayPane } = await loadLegacyRelayBridge()
    const result = await attachLegacyRelayPane(args.data.ptyId, args.data.replayInStream === true)
    if (result.status === 'attached') {
      reattachRepaint.afterReattach(args.data.ptyId)
    } else if (result.status === 'exited') {
      reattachRepaint.forget(args.data.ptyId)
    }
    return result
  })
  ipcMain.handle(CHANNELS.close, async (_event, payload: unknown) => {
    const args = PaneArgsSchema.safeParse(payload)
    if (!args.success) {
      return { status: 'not-bridged' }
    }
    // A deliberate close, as the kill routes record, so its exit reads as an operator close.
    runtime?.()?.markPtyStopRequested(args.data.ptyId)
    reattachRepaint.forget(args.data.ptyId)
    const { closeLegacyRelayPane } = await loadLegacyRelayBridge()
    return closeLegacyRelayPane(args.data.ptyId)
  })
  ipcMain.on(CHANNELS.write, (_event, payload: unknown) => {
    const args = WriteArgsSchema.safeParse(payload)
    if (args.success) {
      loadedLegacyRelayBridge()?.writeLegacyRelayPane(args.data.ptyId, args.data.data)
    }
  })
  ipcMain.on(CHANNELS.resize, (_event, payload: unknown) => {
    const args = ResizeArgsSchema.safeParse(payload)
    if (args.success) {
      loadedLegacyRelayBridge()?.resizeLegacyRelayPane(
        args.data.ptyId,
        args.data.cols,
        args.data.rows
      )
      reattachRepaint.noteResize(args.data.ptyId, args.data.cols, args.data.rows)
    }
  })
  ipcMain.on(CHANNELS.setOutputPaused, (_event, payload: unknown) => {
    const args = PausedArgsSchema.safeParse(payload)
    if (args.success) {
      loadedLegacyRelayBridge()?.setLegacyRelayOutputPaused(
        args.data.ptyId,
        args.data.paused,
        args.data.replayNeeded
      )
    }
  })
  ipcMain.on(CHANNELS.detach, (_event, payload: unknown) => {
    const args = DetachArgsSchema.safeParse(payload)
    if (args.success) {
      loadedLegacyRelayBridge()?.detachLegacyRelayPane(args.data.ptyId, args.data.acquisitionId)
    }
  })
}
