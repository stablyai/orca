import type { Translate } from '../i18n/mobile-i18n'
import type { MobileConnectionDiagnosticPath } from './connection/connection-log-types'

export type ConnectionDiagnosisResumeBoundary = 'app-resumed' | 'network-changed'

export type ConnectionDiagnosisCode =
  | 'healthy'
  | 'relay-resume-rejected'
  | 'relay-unavailable'
  | 'relay-dial-no-code'
  | 'relay-dial-host-offline'
  | 'relay-dial-credential-refused'
  | 'relay-dial-unreachable'
  | 'relay-dial-connecting'
  | 'suspended-dial'
  | 'liveness-timeout'
  | 'relay-session-failed'
  | 'auth-rejected'
  | 'connect-timeout'
  | 'handshake-timeout'
  | 'relay-pending'
  | 'unknown'

export type ConnectionDiagnosisDetail = {
  code: ConnectionDiagnosisCode
  staleSince?: ConnectionDiagnosisResumeBoundary
  activePath?: MobileConnectionDiagnosticPath
  retryMs?: number | null
  closeCode?: number
  linkLocal?: boolean
  relayLiveness?: boolean
  tailscale?: boolean
  relayPending?: boolean
}

export const englishDiagnosticsTranslate: Translate = (_key, fallback, values) =>
  values
    ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name] ?? ''))
    : fallback

export function formatDiagnosisDetail(
  detail: ConnectionDiagnosisDetail,
  t: Translate
): { likelyCause: string; nextStep: string } {
  const base = formatBaseDiagnosis(detail, t)
  if (!detail.staleSince) {
    return base
  }
  const boundary =
    detail.staleSince === 'network-changed'
      ? t('diagnostics.analysis.boundaryNetworkChanged', 'the last network change')
      : t('diagnostics.analysis.boundaryAppResumed', 'the app last resumed')
  return {
    likelyCause: t('diagnostics.analysis.beforeBoundary', 'Before {{boundary}}: {{likelyCause}}', {
      boundary,
      likelyCause: base.likelyCause
    }),
    nextStep: base.nextStep
  }
}

// A link-local host is never dialed directly, so only re-pairing can refresh its Relay access.
function formatRefusedCredentialNextStep(linkLocal: boolean | undefined, t: Translate): string {
  return linkLocal
    ? t('diagnostics.analysis.repairPhone', 'Re-pair this phone.')
    : t(
        'diagnostics.analysis.relayCredentialRefusedNextStep',
        "Connect once on the desktop's network to refresh Relay access, or re-pair."
      )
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

function formatBaseDiagnosis(
  detail: ConnectionDiagnosisDetail,
  t: Translate
): { likelyCause: string; nextStep: string } {
  switch (detail.code) {
    case 'healthy':
      return {
        likelyCause: detail.activePath
          ? t('diagnostics.analysis.healthyViaPath', 'Connection is healthy via {{path}}.', {
              path: formatPath(detail.activePath, t)
            })
          : t('diagnostics.analysis.healthy', 'Connection is healthy.'),
        nextStep: t('diagnostics.analysis.noActionNeeded', 'No action needed.')
      }
    case 'relay-resume-rejected':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayResumeRejected',
          'Relay rejected the saved resume credential.'
        ),
        nextStep: formatRefusedCredentialNextStep(detail.linkLocal, t)
      }
    case 'relay-unavailable':
      return {
        likelyCause:
          detail.retryMs == null
            ? t(
                'diagnostics.analysis.relayUnavailable',
                'Relay service was temporarily unavailable.'
              )
            : t(
                'diagnostics.analysis.relayUnavailableRetry',
                'Relay service was temporarily unavailable and asked Orca to retry in {{delay}}.',
                { delay: formatDelay(detail.retryMs) }
              ),
        nextStep: t(
          'diagnostics.analysis.keepOpenRetryAuto',
          'Keep Orca open; recovery should retry automatically.'
        )
      }
    case 'relay-dial-no-code':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayDialBeforeCell',
          'The Relay dial failed before the cell answered.'
        ),
        nextStep: t(
          'diagnostics.analysis.relayUnreachableNextStep',
          'Check this phone’s network connection; Relay recovery retries automatically.'
        )
      }
    case 'relay-dial-host-offline':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayHostOffline',
          'Relay answered, but the desktop is not connected to it (close code {{code}}, host offline).',
          { code: detail.closeCode }
        ),
        nextStep: t(
          'diagnostics.analysis.relayHostOfflineNextStep',
          'Check the desktop is awake, Orca is running, and it is signed in to Orca Cloud.'
        )
      }
    case 'relay-dial-credential-refused':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayCredentialRefused',
          'Relay refused this device’s relay credential (close code {{code}}).',
          { code: detail.closeCode }
        ),
        nextStep: formatRefusedCredentialNextStep(detail.linkLocal, t)
      }
    case 'relay-dial-unreachable':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayUnreachable',
          'The phone could not reach the Relay cell (transport close {{code}}).',
          { code: detail.closeCode }
        ),
        nextStep: t(
          'diagnostics.analysis.relayUnreachableNextStep',
          'Check this phone’s network connection; Relay recovery retries automatically.'
        )
      }
    case 'relay-dial-connecting':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayDialClosedRetry',
          'Relay closed the dial with code {{code}}; recovery will retry.',
          { code: detail.closeCode }
        ),
        nextStep: t(
          'diagnostics.analysis.relayDialClosedNextStep',
          'Keep Orca open while Relay recovery retries.'
        )
      }
    case 'suspended-dial':
      return {
        likelyCause: t(
          'diagnostics.analysis.suspendedDial',
          'Connection deadline delivery was delayed; the app may have been suspended.'
        ),
        nextStep: t(
          'diagnostics.analysis.suspendedDialNextStep',
          'Orca is re-dialing to check the connection. Keep the app open while it retries.'
        )
      }
    case 'liveness-timeout':
      return {
        likelyCause: t(
          'diagnostics.analysis.livenessTimeout',
          '{{path}} stopped answering authenticated health checks.',
          {
            path: detail.relayLiveness
              ? 'Relay'
              : t('diagnostics.analysis.connectedHost', 'The connected host')
          }
        ),
        nextStep: t(
          'diagnostics.analysis.livenessTimeoutNextStep',
          'Orca closed the stale session and started recovery.'
        )
      }
    case 'relay-session-failed':
      return {
        likelyCause: t(
          'diagnostics.analysis.relaySessionFailed',
          'The active Relay session closed unexpectedly.'
        ),
        nextStep: t(
          'diagnostics.analysis.relaySessionFailedNextStep',
          'Orca started Relay recovery; the event history includes the cell close reason.'
        )
      }
    case 'auth-rejected':
      return {
        likelyCause: t(
          'diagnostics.analysis.authRejected',
          'The desktop rejected this device during authentication.'
        ),
        nextStep: t(
          'diagnostics.analysis.authRejectedNextStep',
          'Confirm the device is still paired; pair it again if the rejection repeats.'
        )
      }
    case 'connect-timeout':
      return {
        likelyCause: detail.tailscale
          ? t(
              'diagnostics.analysis.tailscaleTimeout',
              'The saved Tailscale endpoint did not answer before the connection timeout.'
            )
          : t(
              'diagnostics.analysis.directTimeout',
              'The saved direct endpoint did not answer before the connection timeout.'
            ),
        nextStep: detail.relayPending
          ? t(
              'diagnostics.analysis.relayRecoveryInProgress',
              'Relay recovery is in progress; keep Orca open while it retries.'
            )
          : t(
              'diagnostics.analysis.checkNetworkAndDesktop',
              'Check the local/VPN network and confirm the desktop is awake.'
            )
      }
    case 'handshake-timeout':
      return {
        likelyCause: t(
          'diagnostics.analysis.handshakeTimeout',
          'The endpoint opened, but the encrypted Orca handshake did not finish.'
        ),
        nextStep: t(
          'diagnostics.analysis.handshakeTimeoutNextStep',
          'Confirm the desktop is running a compatible Orca version and retry.'
        )
      }
    case 'relay-pending':
      return {
        likelyCause: t(
          'diagnostics.analysis.relayPending',
          'Relay recovery is selected, but no more specific failure is recorded yet.'
        ),
        nextStep: t(
          'diagnostics.analysis.relayPendingNextStep',
          'Keep this page open while the next recovery event is recorded.'
        )
      }
    case 'unknown':
      return {
        likelyCause: t(
          'diagnostics.analysis.unknown',
          'No single failure cause can be determined from the recorded events.'
        ),
        nextStep: t(
          'diagnostics.analysis.unknownNextStep',
          'Run diagnostics and copy the report again after the next connection attempt.'
        )
      }
  }
}
