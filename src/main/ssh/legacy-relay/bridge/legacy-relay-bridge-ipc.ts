/**
 * The bridge's own IPC channels; the desktop adapter for the legacy relay bridge.
 * COMPAT(legacy-relay-bridge): revisit 2027-01-15.
 */
import type { SshTerminalStream } from '#shared/backend/backend-ssh-ipc-channels'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { LEGACY_RELAY_BRIDGE_CHANNELS as CHANNELS } from '#shared/remote-runtime/relay/legacy-relay-bridge-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  isLegacyRelayBridgedPty,
  loadedLegacyRelayBridge,
  loadLegacyRelayBridge,
  setLegacyRelayOutputPaused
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

export function registerLegacyRelayBridgeIpc(
  ipc: {
    handle(
      channel: string,
      listener: (event: Electron.IpcMainInvokeEvent, payload: unknown) => unknown
    ): void
    on(channel: string, listener: (event: unknown, payload: unknown) => void): void
    removeHandler?(channel: string): void
    removeAllListeners?(channel: string): void
  },
  args: {
    stream?: SshTerminalStream
    runtime?: () => OrcaRuntimeService | null
  }
): void {
  const { runtime, stream } = args
  ipc.removeHandler?.(CHANNELS.listPanes)
  ipc.removeHandler?.(CHANNELS.attach)
  ipc.removeHandler?.(CHANNELS.close)
  for (const channel of [
    CHANNELS.write,
    CHANNELS.resize,
    CHANNELS.setOutputPaused,
    CHANNELS.detach
  ]) {
    ipc.removeAllListeners?.(channel)
  }
  ipc.handle(CHANNELS.listPanes, () => loadedLegacyRelayBridge()?.legacyRelayBridgedPanes() ?? [])
  ipc.handle(CHANNELS.attach, async (event, payload: unknown) => {
    const args = AttachArgsSchema.safeParse(payload)
    if (!args.success) {
      return { status: 'not-bridged' }
    }
    const delivery = stream?.(event.sender.id)
    if (stream && !delivery) {
      return { status: 'unverifiable' }
    }
    const { attachLegacyRelayPane, detachLegacyRelayPane } = await loadLegacyRelayBridge()
    let replaySent = false
    const result = await attachLegacyRelayPane(
      args.data.ptyId,
      delivery
        ? (ptyId, replay) => {
            replaySent = delivery.send({ t: 'push', c: CHANNELS.replay, p: [{ ptyId, replay }] })
          }
        : args.data.replayInStream === true
    )
    if (result.status === 'attached') {
      if (delivery && (!replaySent || delivery.signal.aborted)) {
        detachLegacyRelayPane(args.data.ptyId, result.acquisitionId)
        return { status: 'unverifiable' }
      }
      reattachRepaint.afterReattach(args.data.ptyId)
    } else if (result.status === 'exited') {
      reattachRepaint.forget(args.data.ptyId)
    }
    return result
  })
  ipc.handle(CHANNELS.close, async (_event, payload: unknown) => {
    const args = PaneArgsSchema.safeParse(payload)
    if (!args.success) {
      return { status: 'not-bridged' }
    }
    // A deliberate close, as the kill routes record, so its exit reads as an operator close.
    runtime?.()?.parts.ptyHost.markPtyStopRequested(args.data.ptyId, 'operator')
    reattachRepaint.forget(args.data.ptyId)
    const { closeLegacyRelayPane } = await loadLegacyRelayBridge()
    return closeLegacyRelayPane(args.data.ptyId)
  })
  ipc.on(CHANNELS.write, (_event, payload: unknown) => {
    const args = WriteArgsSchema.safeParse(payload)
    if (args.success) {
      loadedLegacyRelayBridge()?.writeLegacyRelayPane(args.data.ptyId, args.data.data)
    }
  })
  ipc.on(CHANNELS.resize, (_event, payload: unknown) => {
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
  ipc.on(CHANNELS.setOutputPaused, (_event, payload: unknown) => {
    const args = PausedArgsSchema.safeParse(payload)
    if (args.success) {
      setLegacyRelayOutputPaused(args.data.ptyId, args.data.paused, args.data.replayNeeded)
    }
  })
  ipc.on(CHANNELS.detach, (_event, payload: unknown) => {
    const args = DetachArgsSchema.safeParse(payload)
    if (args.success) {
      loadedLegacyRelayBridge()?.detachLegacyRelayPane(args.data.ptyId, args.data.acquisitionId)
    }
  })
}
