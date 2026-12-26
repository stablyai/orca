import type { RelayPhoneCloseReason } from '@orca-cloud/relay-contract/close-codes'
import type { RelayHostCloseReason } from '@orca-cloud/relay-contract/host-close-reason'
import type WebSocket from 'ws'
import { closeRelayWebSocket } from '../relay-websocket-close.js'
import { sendFrame } from './control-frames.js'
import type { HostSessionContext } from './host-session-context.js'

// Put closeReason only on WebSocket close; shipped strict relay-hello parsers reject unknown keys but tolerate unknown close reasons.
export function rejectPhone(
  { observer }: Pick<HostSessionContext, 'observer'>,
  socket: WebSocket,
  code: number,
  closeReason?: RelayHostCloseReason | RelayPhoneCloseReason | null
): void {
  observer.recordPhoneRejection?.(code)
  sendFrame(socket, 'relay-hello', { ok: false, code })
  closeRelayWebSocket(socket, code, closeReason ?? 'relay connection rejected')
}
