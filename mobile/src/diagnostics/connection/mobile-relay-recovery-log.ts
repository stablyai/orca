import type { RelayOriginKind } from '../../../../src/shared/remote-runtime/relay/client/relay-origin-kind'
import type {
  ConnectionDiagnosticCode,
  ConnectionLogLevel,
  ConnectionLogSink,
  MobileConnectionDiagnosticPath
} from './connection-log-types'

export type RelayRecoveryLog = (
  message: string,
  detail?: string,
  evidence?: {
    level?: ConnectionLogLevel
    code?: ConnectionDiagnosticCode
    path?: MobileConnectionDiagnosticPath
    relayCloseCode?: number
    relayOriginKind?: RelayOriginKind
    relayCredentialRejected?: boolean
  }
) => void

let relayLoggerInstanceSequence = 0

// Log every recovery decision to native and in-app diagnostics so relay failures remain inspectable.
export function createRelayRecoveryLog(
  now: () => number,
  onLog?: ConnectionLogSink
): RelayRecoveryLog {
  let sequence = 0
  const instanceId = `${Date.now().toString(36)}-${(++relayLoggerInstanceSequence).toString(36)}`
  return (message, detail, evidence) => {
    console.log(`[relay] ${message}`, detail ?? '')
    onLog?.({
      id: `relay-${instanceId}-${++sequence}`,
      ts: now(),
      level: evidence?.level ?? 'info',
      path: evidence?.path ?? 'relay',
      ...(evidence?.code ? { code: evidence.code } : {}),
      ...(evidence?.relayCloseCode ? { relayCloseCode: evidence.relayCloseCode } : {}),
      ...(evidence?.relayOriginKind ? { relayOriginKind: evidence.relayOriginKind } : {}),
      ...(evidence?.relayCredentialRejected ? { relayCredentialRejected: true } : {}),
      message: `Relay: ${message}`,
      ...(detail ? { detail } : {})
    })
  }
}
