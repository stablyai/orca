import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import type { RelayRecoveryLog } from './mobile-relay-recovery-log'
import { isExplicitCredentialRejection } from '../../transport/relay/relay-credential-eligibility'
import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { StableLogicalRpcClient } from '../../transport/connection/stable-logical-rpc-client'

// One line per client open so a host that never dials relay still says why: no relay routing, or credentials missing.
export function logRelaySupervisorStarted(
  log: RelayRecoveryLog,
  logical: Pick<StableLogicalRpcClient, 'getState'>,
  bundle: MobileRelayCredentialBundle | null
): void {
  log(
    'relay fallback ready',
    `direct=${logical.getState()} credentials=${bundle ? 'saved' : 'missing; recovery will re-read'}`
  )
}

export function logRelayRoutingMissing(log: RelayRecoveryLog): void {
  log('no relay routing saved for this host; relay is offered only after a direct connection')
}

export function logRelayConnected(log: RelayRecoveryLog): void {
  log('runtime channel migrated to relay', undefined, {
    level: 'success',
    code: 'relay-connected'
  })
}

export function logDirectAdopted(log: RelayRecoveryLog, path: 'lan' | 'tailscale'): void {
  log('runtime channel migrated to direct', undefined, {
    level: 'success',
    code: 'direct-adopted',
    path
  })
}

// Close reasons are short server phrases. Only words that can't carry an identifier are kept:
// lowercase letters, hyphens and colons, plus digits in words of at most 4 characters ("4503").
const CLOSE_REASON_MAX_CHARS = 48
const PLAIN_WORD = /^[a-z:-]+$/
const SHORT_WORD = /^[a-z0-9:-]{1,4}$/
const REDACTED = '<redacted>'

/** A relay close reason fit for diagnostics: allowlisted words only, whole words up to 48 chars. */
export function sanitizeRelayCloseReason(reason: string): string {
  let kept = ''
  for (const word of reason.split(/\s+/).filter(Boolean)) {
    const safe = PLAIN_WORD.test(word) || SHORT_WORD.test(word) ? word : REDACTED
    const next = kept ? `${kept} ${safe}` : safe
    if (next.length > CLOSE_REASON_MAX_CHARS) {
      break
    }
    kept = next
  }
  return kept
}

/** `origin=edge close=1001 reason="..."` for a relay socket close; empty for other failures. */
function relayCloseDetail(error: Error): string {
  if (!(error instanceof RelayOuterError)) {
    return ''
  }
  const reason = sanitizeRelayCloseReason(error.closeReason)
  return `; origin=${error.originKind} close=${error.code}${reason ? ` reason="${reason}"` : ''}`
}

// Identical entries fold into a repeat count, so fired vs aborted reads as a hedge hit rate.
const FOREGROUND_HEDGE_MESSAGES = {
  fired: 'foreground hedge dialing a spare relay',
  'relay-answered': 'foreground hedge aborted: retained relay answered',
  'direct-won': 'foreground hedge aborted: direct path won'
} as const

export function logRelayForegroundHedge(
  log: RelayRecoveryLog,
  outcome: keyof typeof FOREGROUND_HEDGE_MESSAGES
): void {
  log(FOREGROUND_HEDGE_MESSAGES[outcome], undefined, {
    code: outcome === 'fired' ? 'relay-hedge-fired' : 'relay-hedge-aborted'
  })
}

export function logRelayDialFailure(
  log: RelayRecoveryLog,
  error: Error | null,
  source: 'dial' | 'active-session' = 'dial'
): void {
  if (!error) {
    return
  }
  const credentialRejected = isExplicitCredentialRejection(error)
  const base = `${error.name}: ${String(error.message).slice(0, 80)}${credentialRejected ? ' (relay-hello refusal)' : ''}${relayCloseDetail(error)}`
  const detail =
    error instanceof RelayDirectorHttpError && error.retryAfterMs != null
      ? `${base}; retry-after=${error.retryAfterMs}ms`
      : base
  log(source === 'dial' ? 'relay dial failed' : 'active relay session failed', detail, {
    level: 'error',
    code: source === 'dial' ? 'relay-dial-failed' : 'relay-session-failed',
    ...(error instanceof RelayOuterError
      ? { relayCloseCode: error.code, relayOriginKind: error.originKind }
      : {}),
    ...(credentialRejected ? { relayCredentialRejected: true } : {})
  })
}

export function logRelayCredentialUnavailable(log: RelayRecoveryLog, hasBundle: boolean): void {
  log(
    hasBundle
      ? 'relay credential expired or rejected; slow reprobe armed'
      : 'no relay credential bundle; slow reprobe armed',
    undefined,
    { level: 'warn', code: 'relay-credential-unavailable' }
  )
}
