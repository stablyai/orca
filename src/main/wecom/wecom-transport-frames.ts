import type { RawData } from 'ws'
import { isRecord } from '#shared/validation/record'
import { errorMessage } from '#shared/errors/error-message'
import {
  WECOM_WS_CMD,
  type WeComEventBody,
  type WeComInboundMessage,
  type WeComWsFrame
} from './wecom-protocol'
import type { WeComTransportCallbacks } from './wecom-transport'

export function parseWeComWsFrame(text: string): WeComWsFrame | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed)) {
      return null
    }
    return {
      ...(typeof parsed.cmd === 'string' ? { cmd: parsed.cmd } : {}),
      ...(isRecord(parsed.headers) ? { headers: parsed.headers } : {}),
      ...(isRecord(parsed.body) ? { body: parsed.body } : {}),
      ...(typeof parsed.errcode === 'number' ? { errcode: parsed.errcode } : {}),
      ...(typeof parsed.errmsg === 'string' ? { errmsg: parsed.errmsg } : {})
    }
  } catch {
    return null
  }
}

function safeCall<T extends unknown[]>(fn: ((...args: T) => void) | undefined, ...args: T): void {
  try {
    fn?.(...args)
  } catch (err) {
    console.warn('[wecom-ws] lifecycle callback threw', errorMessage(err))
  }
}

/** Routes non-ack callback frames; returns handled=false when the frame is an ack to match. */
export function dispatchWeComCallbackFrame(
  raw: RawData,
  callbacks: WeComTransportCallbacks,
  onKicked: () => void
): { handled: boolean; frame: WeComWsFrame | null } {
  const frame = parseWeComWsFrame(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw.toString())
  if (!frame) {
    console.warn('[wecom-ws] ignoring non-JSON frame')
    return { handled: true, frame: null }
  }
  const reqId = frame.headers?.req_id ?? ''
  if (frame.cmd === WECOM_WS_CMD.MSG_CALLBACK) {
    if (isRecord(frame.body)) {
      const rawBody = frame.body
      const inbound: WeComInboundMessage = {
        ...rawBody,
        msgid: typeof rawBody.msgid === 'string' ? rawBody.msgid : '',
        aibotid: typeof rawBody.aibotid === 'string' ? rawBody.aibotid : '',
        chattype: rawBody.chattype === 'group' ? 'group' : 'single',
        from:
          isRecord(rawBody.from) && typeof rawBody.from.userid === 'string'
            ? { userid: rawBody.from.userid }
            : { userid: '' },
        msgtype: typeof rawBody.msgtype === 'string' ? rawBody.msgtype : ''
      }
      safeCall(callbacks.onMessage, inbound, reqId)
    }
    return { handled: true, frame }
  }
  if (frame.cmd === WECOM_WS_CMD.EVENT_CALLBACK) {
    const body: WeComEventBody = isRecord(frame.body) ? frame.body : {}
    if (body.event?.eventtype === 'disconnected_event') {
      onKicked()
    } else {
      safeCall(callbacks.onEvent, body, reqId)
    }
    return { handled: true, frame }
  }
  return { handled: Boolean(frame.cmd), frame }
}
