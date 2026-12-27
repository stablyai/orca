import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import { parseTerminalKittyKeyboardFlags } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { settleSerializeRequest } from '../delivery/serialize-requests'
import type { PtyIpcSession } from '../session'

export function installPtySerializeBufferIpc(session: PtyIpcSession): void {
  const ipcMain = getPtyIpc()
  // One persistent listener dispatches by request ID so concurrent serialization cannot exceed listener limits.
  ipcMain.on(
    'pty:serializeBuffer:response',
    (
      event,
      args: {
        requestId?: string
        snapshot?: {
          data?: unknown
          cols?: unknown
          rows?: unknown
          seq?: unknown
          lastTitle?: unknown
          kittyKeyboardFlags?: unknown
        } | null
      }
    ) => {
      // Only the holding window that received this serialize request may answer it.
      if (typeof args?.requestId !== 'string') {
        return
      }
      const pending = session.pendingSerializeRequests.get(args.requestId)
      if (
        !pending ||
        event.sender !== pending.expectedWebContents ||
        (typeof event.sender.isDestroyed === 'function' && event.sender.isDestroyed())
      ) {
        return
      }
      const snapshot = args.snapshot
      if (
        snapshot &&
        typeof snapshot.data === 'string' &&
        typeof snapshot.cols === 'number' &&
        typeof snapshot.rows === 'number'
      ) {
        const result: {
          data: string
          cols: number
          rows: number
          seq?: number
          lastTitle?: string
          kittyKeyboardFlags?: number
        } = {
          data: snapshot.data,
          cols: snapshot.cols,
          rows: snapshot.rows
        }
        if (typeof snapshot.seq === 'number' && Number.isFinite(snapshot.seq)) {
          result.seq = snapshot.seq
        }
        if (typeof snapshot.lastTitle === 'string' && snapshot.lastTitle.length > 0) {
          result.lastTitle = snapshot.lastTitle
        }
        // Kitty flags require their sequence boundary to reconcile against live bytes.
        const kittyKeyboardFlags = parseTerminalKittyKeyboardFlags(snapshot.kittyKeyboardFlags)
        if (result.seq !== undefined && kittyKeyboardFlags !== undefined) {
          result.kittyKeyboardFlags = kittyKeyboardFlags
        }
        settleSerializeRequest(session, args.requestId, result)
      } else {
        settleSerializeRequest(session, args.requestId, null)
      }
    }
  )
}
