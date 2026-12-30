import { utf8ByteLength } from '../protocol/bridge-caps'
import type { BridgeTerminalKeyId } from '../native-capabilities/bridge-terminal-key'
import { BridgeReplyRefusedError } from './bridge-client-errors'
import type { BridgeRpcClientDiagnostic } from './bridge-client-diagnostics'
import type { BridgeClientRequests } from './bridge-client-requests'
import type { BridgeClientSubscriptions } from './bridge-client-subscriptions'
import {
  readBridgeHostMessage,
  readRefusedBridgeFrameId,
  type BridgeHostMessage
} from '../protocol/bridge-envelope'
import type { BridgeConnectionSnapshot } from '../protocol/bridge-connection-snapshot'
import { reconstructBridgeError } from '../protocol/bridge-error-capture'
import { BRIDGE_APP_INACTIVE_FRAME } from '../page-lifecycle/bridge-app-inactive'
import { BRIDGE_APP_RESUMED_FRAME } from '../page-lifecycle/bridge-app-resumed'
import { BRIDGE_CONNECTOR_RETURN_FRAME } from '../page-lifecycle/bridge-connector-return'
import {
  BRIDGE_BACK_SWIPE_FRAME,
  type BridgeBackSwipe
} from '../native-capabilities/bridge-back-swipe'
import type { ConnectorLinkDeepLink } from '../../../../../src/shared/connectors/connector-return-link-url'

export type BridgeInboundFramePort = {
  requests: BridgeClientRequests
  subscriptions: BridgeClientSubscriptions
  report: (diagnostic: BridgeRpcClientDiagnostic) => void
  acceptInit: (message: Extract<BridgeHostMessage, { type: 'init' }>) => void
  acceptState: (connection: BridgeConnectionSnapshot) => void
  acceptConnectionPath: (connection: BridgeConnectionSnapshot) => void
  acceptBack: () => void
  acceptParked: (pathname: string | null) => void
  acceptAppInactive: () => void
  acceptAppResumed: (round: number, reloading: boolean) => void
  acceptConnectorReturn: (link: ConnectorLinkDeepLink) => void
  acceptTerminalKey: (key: BridgeTerminalKeyId, inputOwner?: string) => void
  acceptBackSwipe: (swipe: BridgeBackSwipe) => void
}

function describeStreamFailure(error: unknown): string {
  return error instanceof Error ? error.message : 'the shell could not keep this stream open'
}

// Settle refused replies instead of silently dropping them and stranding requests; accepted frames dispatch to the exchange their id names.
export function createBridgeInboundFrameReader(
  port: BridgeInboundFramePort
): (json: string) => void {
  const { requests, subscriptions, report } = port

  // Route subscribe errors to streams, not pending requests. Shell error/end already retired the stream; reader refusal must cancel it at the shell to release both slots.
  function failExchange(id: string, error: unknown, shellRetiredStream: boolean): void {
    if (subscriptions.has(id)) {
      // Report before invoking a listener that could throw and hide the diagnostic.
      report({ kind: 'stream-failed', error })
      const message = describeStreamFailure(error)
      if (shellRetiredStream) {
        subscriptions.end(id, message, error)
      } else {
        subscriptions.abandon(id, message, error)
      }
      return
    }
    if (!requests.has(id)) {
      report({ kind: 'unknown-id' })
    }
    requests.fail(id, error)
  }

  function dispatch(message: BridgeHostMessage, json: string): void {
    switch (message.type) {
      case 'init':
        port.acceptInit(message)
        return
      case 'state':
        port.acceptState(message.connection)
        return
      case 'connectionPath':
        port.acceptConnectionPath(message.connection)
        return
      case 'back':
        port.acceptBack()
        return
      case 'parked':
        port.acceptParked(message.pathname ?? null)
        return
      case BRIDGE_APP_INACTIVE_FRAME:
        port.acceptAppInactive()
        return
      case BRIDGE_APP_RESUMED_FRAME:
        port.acceptAppResumed(message.round, message.reloading === true)
        return
      case BRIDGE_CONNECTOR_RETURN_FRAME:
        port.acceptConnectorReturn({ source: message.source, token: message.token })
        return
      case 'terminalKey':
        port.acceptTerminalKey(message.key, message.inputOwner)
        return
      case BRIDGE_BACK_SWIPE_FRAME:
        port.acceptBackSwipe(
          message.phase === 'move'
            ? { phase: 'move', dx: message.dx }
            : { phase: 'end', dx: message.dx, vx: message.vx ?? 0, commit: message.commit === true }
        )
        return
      case 'reply':
        if (!requests.has(message.id)) {
          report({ kind: 'unknown-id' })
        }
        requests.acceptReply(message)
        return
      case 'error':
        failExchange(message.id, reconstructBridgeError(message.error), true)
        return
      case 'event':
        // Binary screencast events carry ASCII base64 + numeric metadata, so json.length is exact UTF-8 byte length.
        subscriptions.deliver(message, 'binary' in message ? json.length : utf8ByteLength(json))
        return
      case 'end':
        report({ kind: 'stream-ended', reason: message.reason })
        subscriptions.end(message.id, `the shell ended this stream (${message.reason})`)
        return
    }
  }

  return (json: string): void => {
    const read = readBridgeHostMessage(json)
    if (read.ok) {
      dispatch(read.message, json)
      return
    }
    report({ kind: 'refused', refusal: read.refusal })
    // Salvaged ids can settle only exchanges the page already opened, never create an exchange from a refused frame.
    const id = readRefusedBridgeFrameId(json)
    if (id !== null && (requests.has(id) || subscriptions.has(id))) {
      failExchange(id, new BridgeReplyRefusedError(read.refusal), false)
    }
  }
}
