import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { translate, type Translate } from '../i18n/mobile-i18n'
import type {
  ConnectionLogEntry,
  MobileConnectionDiagnosticPath
} from './connection/connection-log-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import { refusedCredentialNextStep, relayDialFailure } from './connection-diagnostics-relay-dial'

export type ConnectionDiagnosis = {
  likelyCause: string
  nextStep: string
  reportability: 'none' | 'orca-relay'
}

function makeDiagnosis(
  likelyCause: string,
  nextStep: string,
  reportability: ConnectionDiagnosis['reportability'] = 'none'
): ConnectionDiagnosis {
  return { likelyCause, nextStep, reportability }
}

type DiagnoseConnectionArgs = {
  endpoint: string
  state: ConnectionState
  activePath?: MobileConnectionDiagnosticPath
  pendingPath?: MobileConnectionDiagnosticPath | null
  entries: readonly ConnectionLogEntry[]
}

export function diagnoseConnection(
  args: DiagnoseConnectionArgs,
  t: Translate = translate
): ConnectionDiagnosis {
  if (args.state === 'connected') {
    return makeDiagnosis(
      args.activePath
        ? t('diagnostics.analysis.healthyViaPath', 'Connection is healthy via {{path}}.', {
            path: formatPath(args.activePath, t)
          })
        : t('diagnostics.analysis.healthy', 'Connection is healthy.'),
      t('diagnostics.analysis.noActionNeeded', 'No action needed.')
    )
  }
  const selected = selectDiagnosticFailure(args.entries)
  const failure = selected?.entry
  const evidence = failure ? diagnosticEvidence(failure) : ''
  const diagnosis = diagnoseFailure(args, failure, evidence, t)
  if (!selected?.staleSince) {
    return diagnosis
  }
  // Pre-resume/network-change evidence can explain an unanswered host, but cannot be submitted as a current incident.
  const boundary =
    selected.staleSince === 'network-changed'
      ? t('diagnostics.analysis.boundaryNetworkChanged', 'the last network change')
      : t('diagnostics.analysis.boundaryAppResumed', 'the app last resumed')
  return makeDiagnosis(
    t('diagnostics.analysis.beforeBoundary', 'Before {{boundary}}: {{likelyCause}}', {
      boundary,
      likelyCause: diagnosis.likelyCause
    }),
    diagnosis.nextStep
  )
}

function diagnoseFailure(
  args: DiagnoseConnectionArgs,
  failure: ConnectionLogEntry | undefined,
  evidence: string,
  t: Translate
): ConnectionDiagnosis {
  if (/relay director resolve failed \(401\)/i.test(evidence)) {
    return makeDiagnosis(
      t('diagnostics.analysis.relayResumeRejected', 'Relay rejected the saved resume credential.'),
      refusedCredentialNextStep(args.endpoint, t)
    )
  }

  if (/relay director resolve failed \(503\)/i.test(evidence)) {
    const retryMs = parseRetryDelayMs(evidence)
    return makeDiagnosis(
      retryMs == null
        ? t('diagnostics.analysis.relayUnavailable', 'Relay service was temporarily unavailable.')
        : t(
            'diagnostics.analysis.relayUnavailableRetry',
            'Relay service was temporarily unavailable and asked Orca to retry in {{delay}}.',
            { delay: formatDelay(retryMs) }
          ),
      t(
        'diagnostics.analysis.keepOpenRetryAuto',
        'Keep Orca open; recovery should retry automatically.'
      )
    )
  }

  // After the director branches: a director error also arrives as a relay dial failure.
  const relayDial = relayDialFailure(failure, args.endpoint, t)
  if (relayDial) {
    return relayDial
  }

  if (failure?.code === 'suspended-dial') {
    return makeDiagnosis(
      t(
        'diagnostics.analysis.suspendedDial',
        'Connection deadline delivery was delayed; the app may have been suspended.'
      ),
      t(
        'diagnostics.analysis.suspendedDialNextStep',
        'Orca is re-dialing to check the connection. Keep the app open while it retries.'
      )
    )
  }

  if (/liveness-timeout|liveness timeout|connection health check failed/i.test(evidence)) {
    const relayLiveness = failure?.code === 'liveness-timeout' && failure.path === 'relay'
    const structuredDirectLiveness =
      failure?.code === 'liveness-timeout' &&
      (failure.path === 'lan' || failure.path === 'tailscale')
    const path =
      relayLiveness || (!structuredDirectLiveness && args.activePath === 'relay')
        ? 'Relay'
        : t('diagnostics.analysis.connectedHost', 'The connected host')
    return makeDiagnosis(
      t(
        'diagnostics.analysis.livenessTimeout',
        '{{path}} stopped answering authenticated health checks.',
        { path }
      ),
      t(
        'diagnostics.analysis.livenessTimeoutNextStep',
        'Orca closed the stale session and started recovery.'
      ),
      relayLiveness ? 'orca-relay' : 'none'
    )
  }

  if (/relay-session-failed|active relay session failed/i.test(evidence)) {
    return makeDiagnosis(
      t('diagnostics.analysis.relaySessionFailed', 'The active Relay session closed unexpectedly.'),
      t(
        'diagnostics.analysis.relaySessionFailedNextStep',
        'Orca started Relay recovery; the event history includes the cell close reason.'
      ),
      failure?.code === 'relay-session-failed' && failure.path === 'relay' ? 'orca-relay' : 'none'
    )
  }

  if (/authentication-rejected|unauthorized|pairing may be revoked/i.test(evidence)) {
    return makeDiagnosis(
      t(
        'diagnostics.analysis.authRejected',
        'The desktop rejected this device during authentication.'
      ),
      t(
        'diagnostics.analysis.authRejectedNextStep',
        'Confirm the device is still paired; pair it again if the rejection repeats.'
      )
    )
  }

  if (/connect-timeout|websocket connect timeout/i.test(evidence)) {
    return makeDiagnosis(
      isTailscaleEndpoint(args.endpoint)
        ? t(
            'diagnostics.analysis.tailscaleTimeout',
            'The saved Tailscale endpoint did not answer before the connection timeout.'
          )
        : t(
            'diagnostics.analysis.directTimeout',
            'The saved direct endpoint did not answer before the connection timeout.'
          ),
      args.pendingPath === 'relay'
        ? t(
            'diagnostics.analysis.relayRecoveryInProgress',
            'Relay recovery is in progress; keep Orca open while it retries.'
          )
        : t(
            'diagnostics.analysis.checkNetworkAndDesktop',
            'Check the local/VPN network and confirm the desktop is awake.'
          )
    )
  }

  if (
    failure?.closedDuring === 'handshake' ||
    /handshake-timeout|handshake timeout/i.test(evidence)
  ) {
    return makeDiagnosis(
      t(
        'diagnostics.analysis.handshakeTimeout',
        'The endpoint opened, but the encrypted Orca handshake did not finish.'
      ),
      t(
        'diagnostics.analysis.handshakeTimeoutNextStep',
        'Confirm the desktop is running a compatible Orca version and retry.'
      )
    )
  }

  if (args.pendingPath === 'relay') {
    return makeDiagnosis(
      t(
        'diagnostics.analysis.relayPending',
        'Relay recovery is selected, but no more specific failure is recorded yet.'
      ),
      t(
        'diagnostics.analysis.relayPendingNextStep',
        'Keep this page open while the next recovery event is recorded.'
      )
    )
  }

  if (failure?.closedDuring === 'dial') {
    return makeDiagnosis(
      t(
        'diagnostics.analysis.dialFailed',
        'The phone could not open a connection to the saved endpoint.'
      ),
      t(
        'diagnostics.analysis.dialFailedNextStep',
        'Check the local/VPN network, and confirm that Orca is running on the desktop and its address has not changed.'
      )
    )
  }

  return makeDiagnosis(
    t(
      'diagnostics.analysis.unknown',
      'No single failure cause can be determined from the recorded events.'
    ),
    t(
      'diagnostics.analysis.unknownNextStep',
      'Run diagnostics and copy the report again after the next connection attempt.'
    )
  )
}

const noopTranslate: Translate = (_key, fallback) => fallback

export function getReportableConnectionIncidentId(args: DiagnoseConnectionArgs): string | null {
  const selected = selectDiagnosticFailure(args.entries)
  if (!selected || selected.staleSince) {
    return null
  }
  return diagnoseFailure(args, selected.entry, diagnosticEvidence(selected.entry), noopTranslate)
    .reportability === 'orca-relay'
    ? selected.entry.id
    : null
}

// Prefer current-window failures, then mark older evidence stale; frequent iOS resumes must not erase the only known cause.
function selectDiagnosticFailure(
  entries: readonly ConnectionLogEntry[]
): { entry: ConnectionLogEntry; staleSince: ResumeBoundary | null } | undefined {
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

type ResumeBoundary = 'app-resumed' | 'network-changed'

function isResumeBoundaryCode(code: ConnectionLogEntry['code']): code is ResumeBoundary {
  return code === 'app-resumed' || code === 'network-changed'
}

function isResumeBoundary(entry: ConnectionLogEntry): boolean {
  return isResumeBoundaryCode(entry.code)
}

function diagnosticEvidence(entry: ConnectionLogEntry): string {
  // A closed socket's detail can quote a proxy's "401 Unauthorized", which is not the desktop's answer.
  if (entry.code === 'socket-closed') {
    return ''
  }
  return `${entry.code ?? ''} ${entry.message} ${entry.detail ?? ''}`
}

function isDiagnosticFailure(entry: ConnectionLogEntry): boolean {
  if (entry.closedDuring) {
    return true
  }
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

function formatDelay(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`
}

function formatPath(path: MobileConnectionDiagnosticPath, t: Translate): string {
  if (path === 'relay') {
    return 'Relay'
  }
  return path === 'tailscale'
    ? t('diagnostics.analysis.pathTailscaleDirect', 'Tailscale/direct')
    : t('diagnostics.analysis.pathLanDirect', 'LAN/direct')
}
