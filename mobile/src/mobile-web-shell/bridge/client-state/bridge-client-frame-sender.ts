import type { BridgeClientMessage } from '../protocol/bridge-envelope'
import { isBridgeFrameWithinCap, utf8ByteLength } from '../protocol/bridge-caps'
import type { BridgeRpcClientDiagnostic } from './bridge-client-diagnostics'

export function createBridgeFrameSender(
  send: (json: string) => void,
  report: (diagnostic: BridgeRpcClientDiagnostic) => void
) {
  // Never throw: serialization/transport failure must return control to request-id cleanup. Keep JSON.stringify inside try for cycles, BigInt and throwing toJSON.
  // Refuse oversize using the shell’s exact predicate before posting, or the receiver drops it and leaves the caller waiting forever.
  return function sendFrame(frame: BridgeClientMessage): 'sent' | 'oversized' | 'port-failed' {
    try {
      const json = JSON.stringify(frame)
      if (!isBridgeFrameWithinCap(json)) {
        // Count UTF-8 bytes like Swift utf8.count and Kotlin UTF_8 size; JS code units undercount non-ASCII requests.
        report({ kind: 'send-oversized', bytes: utf8ByteLength(json) })
        return 'oversized'
      }
      send(json)
      return 'sent'
    } catch (error) {
      report({ kind: 'send-failed', error })
      return 'port-failed'
    }
  }
}
