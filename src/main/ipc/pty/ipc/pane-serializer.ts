import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getPtyIpc } from '../pty-host-bindings'
import { isValidPaneKey } from '../pane/key-state'
import {
  declarePendingPaneSerializer,
  deletePendingPtyIdIfUnowned,
  pendingPtyIdBySerializerGeneration,
  rendererSerializerReadiness,
  settlePendingPaneSerializer
} from '../pane/serializer-state'

export function installPtyPaneSerializerIpc(): void {
  const ipcMain = getPtyIpc()
  // Predeclare serializer ownership before spawn; see docs/mobile-prefer-renderer-scrollback.md.
  ipcMain.handle(
    'pty:declarePendingPaneSerializer',
    async (event, args: { paneKey?: unknown }): Promise<number> => {
      if (!isValidPaneKey(args?.paneKey)) {
        throw new Error('Invalid paneKey')
      }
      return declarePendingPaneSerializer(args.paneKey, event?.sender)
    }
  )

  ipcMain.handle(
    'pty:settlePaneSerializer',
    async (_event, args: { paneKey?: unknown; gen?: unknown }): Promise<void> => {
      if (!isValidPaneKey(args?.paneKey) || typeof args.gen !== 'number') {
        return
      }
      const ptyId = pendingPtyIdBySerializerGeneration.get(args.gen)
      const settledCurrentGeneration = settlePendingPaneSerializer(args.paneKey, args.gen)
      // Keep generation-to-PTY binding through late teardown without letting a stale pre-restart gen delete another pane's binding.
      deletePendingPtyIdIfUnowned(args.gen)
      if (settledCurrentGeneration && ptyId) {
        rendererSerializerReadiness.markReady(ptyId)
      }
    }
  )

  ipcMain.handle(
    'pty:clearPendingPaneSerializer',
    async (_event, args: { paneKey?: unknown; gen?: unknown }): Promise<void> => {
      if (!isValidPaneKey(args?.paneKey) || typeof args.gen !== 'number') {
        return
      }
      settlePendingPaneSerializer(args.paneKey, args.gen)
      deletePendingPtyIdIfUnowned(args.gen)
    }
  )

  ipcMain.handle(
    'pty:reportRendererSerializerReady',
    async (_event, args: { ptyId?: unknown }): Promise<void> => {
      if (
        typeof args?.ptyId !== 'string' ||
        !isRemoteRuntimePtyId(args.ptyId) ||
        args.ptyId.length > 512
      ) {
        return
      }
      // Remote-runtime panes bypass local spawn coordination; readiness must use their exact PTY ID.
      rendererSerializerReadiness.markReady(args.ptyId)
    }
  )
}
