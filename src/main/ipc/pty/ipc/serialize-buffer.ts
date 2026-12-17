import {
  extractPartialEscapeTail,
  MAX_PARTIAL_ESCAPE_TAIL_LENGTH
} from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { randomUUID } from 'node:crypto'
import { getPtyIpc } from '../pty-host-bindings'
import { parseTerminalKittyKeyboardFlags } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import type { PtyIpcSession, SerializeResult } from '../session'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

export function settleSerializeRequest(
  session: PtyIpcSession,
  requestId: string,
  result: SerializeResult
): void {
  const pending = session.pendingSerializeRequests.get(requestId)
  if (!pending) {
    return
  }
  clearTimeout(pending.timeout)
  session.pendingSerializeRequests.delete(requestId)
  pending.resolve(result)
}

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
          pendingEscapeTailAnsi?: unknown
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
        const result: NonNullable<SerializeResult> = {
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
        const tail = snapshot.pendingEscapeTailAnsi
        if (
          result.seq !== undefined &&
          typeof tail === 'string' &&
          tail.length > 0 &&
          tail.length <= MAX_PARTIAL_ESCAPE_TAIL_LENGTH &&
          extractPartialEscapeTail(tail) === tail
        ) {
          result.pendingEscapeTailAnsi = tail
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

export function requestSerializedBuffer(
  session: PtyIpcSession,
  ptyId: string,
  opts?: { scrollbackRows?: number }
): Promise<SerializeResult> {
  const slot = session.ptyWindowHolders.resolveLiveSlot(ptyId)
  if (!slot || !windowHearsPty(ptyId)) {
    return Promise.resolve(null)
  }

  const requestId = randomUUID()
  return new Promise<SerializeResult>((resolve) => {
    const timeout = setTimeout(() => {
      settleSerializeRequest(session, requestId, null)
    }, 750)
    session.pendingSerializeRequests.set(requestId, {
      resolve,
      timeout,
      expectedWebContents: slot.webContents
    })
    const payload: {
      requestId: string
      ptyId: string
      opts?: { scrollbackRows?: number }
    } = { requestId, ptyId }
    if (opts) {
      payload.opts = opts
    }
    slot.webContents.send('pty:serializeBuffer:request', payload)
  })
}
