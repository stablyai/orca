import { randomUUID } from 'node:crypto'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import type { PtyIpcSession, SerializeResult } from '../session'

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
