import type { RelayOriginKind } from '../../../../src/shared/remote-runtime/relay/client/relay-origin-kind'
export type ConnectionLogLevel = 'info' | 'success' | 'warn' | 'error'

export type MobileConnectionDiagnosticPath = 'lan' | 'tailscale' | 'relay'

export type ConnectionDiagnosticCode =
  | 'native-render-failed'
  | 'js-thread-stalled'
  | 'client-session-started'
  | 'app-resumed'
  | 'network-changed'
  | 'suspended-dial'
  | 'connect-timeout'
  | 'handshake-timeout'
  | 'authentication-rejected'
  | 'socket-closed'
  | 'liveness-timeout'
  | 'retry-scheduled'
  | 'relay-dial-failed'
  | 'relay-session-failed'
  | 'relay-connected'
  | 'direct-connected'
  // A direct connection took over from Relay; 'direct-connected' alone may be a speed check.
  | 'direct-adopted'
  | 'relay-credential-unavailable'
  | 'relay-hedge-fired'
  | 'relay-hedge-aborted'
  | 'host-open-failed'
  // OTA web shell lifecycle; diagnostics only, never read as connection failures.
  | 'web-shell-flow'
  | 'web-shell-page'
  | 'web-shell-stalled'
  | 'web-shell-bridge'

export type ConnectionLogEntry = {
  id: string
  ts: number
  level: ConnectionLogLevel
  message: string
  detail?: string
  code?: ConnectionDiagnosticCode
  verificationProbe?: boolean
  path?: MobileConnectionDiagnosticPath
  // Carry the relay close code separately so diagnostics need not parse detail.
  relayCloseCode?: number
  /** Which kind of relay origin closed (edge, GCE cell, front door, director); never a URL. */
  relayOriginKind?: RelayOriginKind
  relayCredentialRejected?: boolean
  /** How far a direct socket got before it closed; absent once it was authenticated. */
  closedDuring?: 'dial' | 'handshake'
  // Identical repeats fold into one entry: ts is the last sighting, firstTs the first.
  repeatCount?: number
  firstTs?: number
}

export type ConnectionLogSink = (entry: ConnectionLogEntry) => void

export type ConnectionLogEmitter = (
  level: ConnectionLogLevel,
  message: string,
  detail?: string,
  evidence?: Pick<ConnectionLogEntry, 'code' | 'path' | 'closedDuring'>
) => void
