import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { isUndialableLinkLocal } from '../transport/connection/connection-health'
import {
  relayHostReachabilityForCloseCode,
  type RelayHostReachabilityFromCloseCode
} from '../transport/relay/relay-host-reachability'
import type { Translate } from '../i18n/mobile-i18n'
import type {
  ConnectionLogEntry,
  MobileConnectionDiagnosticPath
} from './connection/connection-log-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  englishDiagnosticsTranslate,
  formatDiagnosisDetail,
  type ConnectionDiagnosisCode,
  type ConnectionDiagnosisDetail,
  type ConnectionDiagnosisResumeBoundary
} from './connection-diagnostics-copy'

export type { ConnectionDiagnosisCode, ConnectionDiagnosisDetail }

export type ConnectionDiagnosis = {
  likelyCause: string
  nextStep: string
  reportability: 'none' | 'orca-relay'
  detail?: ConnectionDiagnosisDetail
}

type DiagnoseConnectionArgs = {
  endpoint: string
  state: ConnectionState
  activePath?: MobileConnectionDiagnosticPath
  pendingPath?: MobileConnectionDiagnosticPath | null
  entries: readonly ConnectionLogEntry[]
}

export function localizeConnectionDiagnosis(
  diagnosis: ConnectionDiagnosis,
  t: Translate
): { likelyCause: string; nextStep: string } {
  return diagnosis.detail ? formatDiagnosisDetail(diagnosis.detail, t) : diagnosis
}

export function diagnoseConnection(args: DiagnoseConnectionArgs): ConnectionDiagnosis {
  if (args.state === 'connected') {
    const detail: ConnectionDiagnosisDetail = { code: 'healthy', activePath: args.activePath }
    return {
      ...formatDiagnosisDetail(detail, englishDiagnosticsTranslate),
      reportability: 'none',
      detail
    }
  }
  const selected = selectDiagnosticFailure(args.entries)
  const failure = selected?.entry
  const evidence = failure ? diagnosticEvidence(failure) : ''
  const result = diagnoseFailureDetail(args, failure, evidence)
  // Pre-resume/network-change evidence can explain an unanswered host, but cannot be submitted as a current incident.
  const detail: ConnectionDiagnosisDetail = selected?.staleSince
    ? { ...result.detail, staleSince: selected.staleSince }
    : result.detail
  return {
    ...formatDiagnosisDetail(detail, englishDiagnosticsTranslate),
    reportability: selected?.staleSince ? 'none' : result.reportability,
    detail
  }
}

function diagnoseFailureDetail(
  args: DiagnoseConnectionArgs,
  failure: ConnectionLogEntry | undefined,
  evidence: string
): { detail: ConnectionDiagnosisDetail; reportability: 'none' | 'orca-relay' } {
  if (/relay director resolve failed \(401\)/i.test(evidence)) {
    return {
      detail: { code: 'relay-resume-rejected', linkLocal: isUndialableLinkLocal(args.endpoint) },
      reportability: 'none'
    }
  }
  if (/relay director resolve failed \(503\)/i.test(evidence)) {
    return {
      detail: { code: 'relay-unavailable', retryMs: parseRetryDelayMs(evidence) },
      reportability: 'none'
    }
  }
  // After the director branches: a director error also arrives as a relay dial failure.
  const relayDial = relayDialFailureDetail(failure, args.endpoint)
  if (relayDial) {
    return { detail: relayDial, reportability: 'none' }
  }
  if (failure?.code === 'suspended-dial') {
    return { detail: { code: 'suspended-dial' }, reportability: 'none' }
  }
  if (/liveness-timeout|liveness timeout|connection health check failed/i.test(evidence)) {
    const relayLiveness = failure?.code === 'liveness-timeout' && failure.path === 'relay'
    const structuredDirectLiveness =
      failure?.code === 'liveness-timeout' &&
      (failure.path === 'lan' || failure.path === 'tailscale')
    return {
      detail: {
        code: 'liveness-timeout',
        relayLiveness: relayLiveness || (!structuredDirectLiveness && args.activePath === 'relay')
      },
      reportability: relayLiveness ? 'orca-relay' : 'none'
    }
  }
  if (/relay-session-failed|active relay session failed/i.test(evidence)) {
    return {
      detail: { code: 'relay-session-failed' },
      reportability:
        failure?.code === 'relay-session-failed' && failure.path === 'relay' ? 'orca-relay' : 'none'
    }
  }
  if (/authentication-rejected|unauthorized|pairing may be revoked/i.test(evidence)) {
    return { detail: { code: 'auth-rejected' }, reportability: 'none' }
  }
  if (/connect-timeout|websocket connect timeout/i.test(evidence)) {
    return {
      detail: {
        code: 'connect-timeout',
        tailscale: isTailscaleEndpoint(args.endpoint),
        relayPending: args.pendingPath === 'relay'
      },
      reportability: 'none'
    }
  }
  if (/handshake-timeout|handshake timeout/i.test(evidence)) {
    return { detail: { code: 'handshake-timeout' }, reportability: 'none' }
  }
  if (args.pendingPath === 'relay') {
    return { detail: { code: 'relay-pending' }, reportability: 'none' }
  }
  return { detail: { code: 'unknown' }, reportability: 'none' }
}

export function getReportableConnectionIncidentId(args: DiagnoseConnectionArgs): string | null {
  const selected = selectDiagnosticFailure(args.entries)
  if (!selected || selected.staleSince) {
    return null
  }
  return diagnoseFailureDetail(args, selected.entry, diagnosticEvidence(selected.entry))
    .reportability === 'orca-relay'
    ? selected.entry.id
    : null
}

const RELAY_DIAL_CODE_MAP: Record<RelayHostReachabilityFromCloseCode, ConnectionDiagnosisCode> = {
  'host-offline': 'relay-dial-host-offline',
  'credential-refused': 'relay-dial-credential-refused',
  unreachable: 'relay-dial-unreachable',
  connecting: 'relay-dial-connecting'
}

// The relay code names desktop state; a direct timeout may only mean the phone is off LAN. Neither cause is reportable as a relay fault.
function relayDialFailureDetail(
  failure: ConnectionLogEntry | undefined,
  endpoint: string
): ConnectionDiagnosisDetail | null {
  if (failure?.code !== 'relay-dial-failed') {
    return null
  }
  const closeCode = failure.relayCloseCode
  if (closeCode == null) {
    return { code: 'relay-dial-no-code' }
  }
  const reachability = relayHostReachabilityForCloseCode(
    closeCode,
    failure.relayCredentialRejected === true
  )
  return {
    code: RELAY_DIAL_CODE_MAP[reachability],
    closeCode,
    linkLocal: isUndialableLinkLocal(endpoint)
  }
}

// Prefer current-window failures, then mark older evidence stale; frequent iOS resumes must not erase the only known cause.
function selectDiagnosticFailure(
  entries: readonly ConnectionLogEntry[]
): { entry: ConnectionLogEntry; staleSince: ConnectionDiagnosisResumeBoundary | null } | undefined {
  const sessionStart = entries.findLastIndex(isSessionBoundary) + 1
  const sinceSession = entries.slice(sessionStart)
  const boundaryIndex = sinceSession.findLastIndex(isResumeBoundary)
  const current = newestFailure(sinceSession.slice(boundaryIndex + 1))
  if (current) {
    return { entry: current, staleSince: null }
  }
  const stale = newestFailure(sinceSession.slice(0, boundaryIndex + 1))
  const boundary = sinceSession[boundaryIndex]?.code
  return stale && isResumeBoundaryCode(boundary)
    ? { entry: stale, staleSince: boundary }
    : undefined
}

// Relay evidence names desktop state and outranks off-LAN direct timeouts; among relay failures, prefer the newest.
function newestFailure(entries: readonly ConnectionLogEntry[]): ConnectionLogEntry | undefined {
  const newestFirst = entries.toReversed().filter(isDiagnosticFailure)
  return newestFirst.find((entry) => entry.path === 'relay') ?? newestFirst[0]
}

function isSessionBoundary(entry: ConnectionLogEntry): boolean {
  return (
    entry.code === 'client-session-started' ||
    entry.code === 'relay-connected' ||
    entry.code === 'direct-connected' ||
    entry.message === 'Authenticated'
  )
}

function isResumeBoundaryCode(
  code: ConnectionLogEntry['code']
): code is ConnectionDiagnosisResumeBoundary {
  return code === 'app-resumed' || code === 'network-changed'
}

function isResumeBoundary(entry: ConnectionLogEntry): boolean {
  return isResumeBoundaryCode(entry.code)
}

function diagnosticEvidence(entry: ConnectionLogEntry): string {
  return `${entry.code ?? ''} ${entry.message} ${entry.detail ?? ''}`
}

function isDiagnosticFailure(entry: ConnectionLogEntry): boolean {
  if (entry.code === 'native-render-failed') {
    return false
  }
  return /suspended-dial|relay director resolve failed \((?:401|503)\)|liveness-timeout|liveness timeout|connection health check failed|relay-dial-failed|relay dial failed|relay-session-failed|active relay session failed|authentication-rejected|unauthorized|pairing may be revoked|connect-timeout|websocket connect timeout|handshake-timeout|handshake timeout/i.test(
    diagnosticEvidence(entry)
  )
}

function parseRetryDelayMs(evidence: string): number | null {
  const match = /retry(?:-|\s)?after(?:=|\s)(\d+)ms/i.exec(evidence)
  return match ? Number(match[1]) : null
}
