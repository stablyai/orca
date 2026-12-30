import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import type { Translate } from '../../i18n/mobile-i18n'
import type { RelayHostReachability } from '../relay/relay-host-reachability'
import type { MobileConnectionPath } from './stable-logical-rpc-client'
import type { ConnectionState } from './connection-state'

// Absorb brief wake/network failures before warning; keep unreachable aligned with the retry loop’s GIVE_UP_AFTER_ATTEMPTS.
// After a prior success, stale time distinguishes a changed/unreachable host from a transient drop.
const WARNING_ATTEMPTS = 3
const UNREACHABLE_ATTEMPTS = 12
const STALE_SINCE_LAST_CONNECT_MS = 60_000

/** A redial still inside the attempts the UI calls connecting, before it warns the host is unreachable. */
export function isEarlyConnectRetry(
  state: ConnectionState,
  readReconnectAttempts: () => number
): boolean {
  return state === 'reconnecting' && readReconnectAttempts() < WARNING_ATTEMPTS
}

// Relay verdicts describe the desktop directly; Tailscale advice would misdiagnose offline/signed-out hosts.
// A link-local endpoint (169.254/16, fe80::/10, or 169.254/16 mapped into IPv6) is never dialed, so only re-pairing refreshes its
// Relay access. A literal-prefix check: the full shared parser costs the web bundle's size budget.
export function isUndialableLinkLocal(endpoint: string | null | undefined): boolean {
  return /\/\/(169\.254\.|\[(fe[89ab]|::ffff:(169\.254\.|a9fe:)))/i.test(endpoint ?? '')
}

function relayHostCopy(
  t: Translate
): Record<
  Exclude<RelayHostReachability, 'connecting'>,
  { kind: 'warning' | 'unreachable'; label: (host: string) => string; detail: string }
> {
  return {
    'signed-out': {
      kind: 'unreachable',
      label: (host) =>
        t('connection.connectionHealth.signInRequired', 'Sign-in required on {{host}}', {
          host
        }),
      detail: t(
        'connection.connectionHealth.signInDetail',
        'Sign in to Orca on your desktop to reconnect'
      )
    },
    'host-offline': {
      kind: 'unreachable',
      label: (host) =>
        t('connection.connectionHealth.hostOffline', '{{host}} is offline', { host }),
      detail: t(
        'connection.connectionHealth.hostOfflineDetail',
        "Check it's awake, Orca is running, and you're signed in"
      )
    },
    // The computer is on, so this is a problem and not a computer that is only off.
    'host-unresponsive': {
      kind: 'unreachable',
      label: () => t('connection.connectionHealth.connectFailed', "Can't connect"),
      detail: t(
        'worktree.hostWorkspaceListStates.checkHost',
        'Check that your computer is awake and Orca is running'
      )
    },
    // Relay refuses missing, expired and revoked credentials alike; one direct connection refreshes the first two.
    'credential-refused': {
      kind: 'unreachable',
      label: (host) =>
        t('connection.connectionHealth.relayAccessRefused', 'Relay refused access for {{host}}', {
          host
        }),
      // Placeholder: refusedCredentialDetail fills in the host-specific advice for this verdict only.
      detail: ''
    },
    // Cell reachability failure says nothing about desktop health, so keep it amber.
    unreachable: {
      kind: 'warning',
      label: () => t('connection.connectionHealth.relayUnreachable', "Can't reach Relay"),
      detail: t('connection.connectionHealth.checkConnection', 'Check your connection')
    }
  }
}

// Only a refused verdict pays for the endpoint check and the interpolated advice.
function refusedCredentialDetail(
  host: string,
  endpoint: string | null | undefined,
  t: Translate
): string {
  return isUndialableLinkLocal(endpoint)
    ? t('connection.connectionHealth.rePairDetail', 'Re-pair with your desktop')
    : t(
        'connection.connectionHealth.relayAccessRefreshDetail',
        'Connect once on {{host}}’s network to refresh Relay access, or re-pair',
        { host }
      )
}

/** The Relay evidence a verdict came from, so callers can tell a desktop that is off from one Relay cannot vouch for. */
export type RelayHostVerdict = Exclude<RelayHostReachability, 'connecting'>

export type ConnectionVerdict =
  | { kind: 'normal'; label: string; dialing?: boolean }
  | { kind: 'warning'; label: string; hint?: string; detail?: string; relay?: RelayHostVerdict }
  | {
      kind: 'unreachable'
      label: string
      reason: 'never-connected' | 'stale'
      hint?: string
      // A second line the row renders under the label; the label alone must still stand.
      detail?: string
      relay?: RelayHostVerdict
    }
  | { kind: 'auth-failed'; label: string }

// Recompute staleness against now; lastConnectedAt itself is a fixed timestamp.
export function classifyConnection(
  args: {
    state: ConnectionState
    reconnectAttempts: number
    lastConnectedAt: number | null
    // A pinned endpoint enables Tailscale-specific hints.
    endpoint?: string | null
    pendingPath?: MobileConnectionPath | null
    // Credential refusal needs re-pairing and outranks connecting state.
    pairingRejected?: boolean
    // Explicit relay evidence outranks retry-count inference; connecting means no verdict yet.
    relayHostReachability?: RelayHostReachability
    // Include host identity because header labels can appear without a row title.
    hostName?: string
    nowMs?: number
    // Callers that read only the verdict's kind (Home's unreachable projection) skip formatting refusal advice.
    omitAdvice?: boolean
  },
  t: Translate
): ConnectionVerdict {
  const { state, reconnectAttempts, lastConnectedAt } = args
  const now = args.nowMs ?? Date.now()
  const hint = isTailscaleEndpoint(args.endpoint)
    ? t('connection.connectionHealth.tailscaleHint', 'check Tailscale')
    : undefined
  const host = args.hostName?.trim() || t('connection.connectionHealth.hostFallback', 'Host')
  const staleReason = lastConnectedAt == null ? 'never-connected' : 'stale'

  // An unrecognized pairing needs re-pairing, not more retries.
  if (state === 'auth-failed' || (args.pairingRejected && state !== 'connected')) {
    return {
      kind: 'auth-failed',
      label: t(
        'connection.connectionHealth.pairingInvalid',
        'Pairing invalid — re-pair with your desktop'
      )
    }
  }

  if (state === 'connected') {
    return {
      kind: 'normal',
      label: t('connection.connectionHealth.connected', 'Connected')
    }
  }

  // Revoked pairing outranks sign-in advice; explicit relay verdicts must survive a cleared pending path.
  const reachability = args.relayHostReachability ?? 'connecting'
  if (reachability !== 'connecting') {
    const copy = relayHostCopy(t)[reachability]
    return copy.kind === 'warning'
      ? { kind: 'warning', label: copy.label(host), detail: copy.detail, relay: reachability }
      : {
          kind: 'unreachable',
          label: copy.label(host),
          reason: staleReason,
          detail:
            reachability === 'credential-refused' && !args.omitAdvice
              ? refusedCredentialDetail(host, args.endpoint, t)
              : copy.detail,
          relay: reachability
        }
  }

  // A stale pending path can outlive its retry timer; narrate relay only during dialing or recorded retry progress.
  if (args.pendingPath === 'relay' && (state !== 'disconnected' || reconnectAttempts > 0)) {
    if (reconnectAttempts >= UNREACHABLE_ATTEMPTS) {
      if (lastConnectedAt == null) {
        return {
          kind: 'unreachable',
          label: t('connection.connectionHealth.relayConnectFailed', "Can't connect via Relay"),
          reason: 'never-connected'
        }
      }
      if (now - lastConnectedAt >= STALE_SINCE_LAST_CONNECT_MS) {
        return {
          kind: 'unreachable',
          label: t('connection.connectionHealth.relayConnectFailed', "Can't connect via Relay"),
          reason: 'stale'
        }
      }
    } else if (reconnectAttempts >= WARNING_ATTEMPTS) {
      return {
        kind: 'warning',
        label: t('connection.connectionHealth.relayConnectFailed', "Can't connect via Relay")
      }
    }
    return {
      kind: 'normal',
      label: t('connection.connectionHealth.connectingViaRelay', 'Connecting via Relay…'),
      dialing: true
    }
  }

  if (state === 'disconnected') {
    return {
      kind: 'normal',
      label: t('connection.connectionHealth.disconnected', 'Disconnected')
    }
  }

  // Apply escalation through every redial state so failures cannot revert to Connecting during each attempt.
  if (reconnectAttempts >= UNREACHABLE_ATTEMPTS) {
    if (lastConnectedAt == null) {
      return {
        kind: 'unreachable',
        label: t('connection.connectionHealth.desktopUnreachable', "Can't reach desktop"),
        reason: 'never-connected',
        hint
      }
    }
    if (now - lastConnectedAt >= STALE_SINCE_LAST_CONNECT_MS) {
      return {
        kind: 'unreachable',
        label: t('connection.connectionHealth.desktopUnreachable', "Can't reach desktop"),
        reason: 'stale',
        hint
      }
    }
  }

  if (reconnectAttempts >= WARNING_ATTEMPTS) {
    return {
      kind: 'warning',
      label: t('connection.connectionHealth.connectFailed', "Can't connect"),
      hint
    }
  }

  return {
    kind: 'normal',
    label:
      state === 'reconnecting'
        ? t('connection.connectionHealth.reconnecting', 'Reconnecting…')
        : t('connection.connectionHealth.connecting', 'Connecting…'),
    dialing: true
  }
}

// Retries the user should hear about; auth-failed has its own re-pair remedy.
export function isConnectionOutage(
  verdict: ConnectionVerdict
): verdict is Extract<ConnectionVerdict, { kind: 'warning' | 'unreachable' }> {
  return verdict.kind === 'warning' || verdict.kind === 'unreachable'
}

export function isConnectionDialing(verdict: ConnectionVerdict): boolean {
  return verdict.kind === 'normal' && verdict.dialing === true
}

/** The computer is only off, which is no problem to colour or explain in passing. */
export function isComputerOff(verdict: ConnectionVerdict | undefined): boolean {
  return verdict?.kind === 'unreachable' && verdict.relay === 'host-offline'
}

/** The label where the computer's name is already beside it. */
export function verdictLabelBesideName(verdict: ConnectionVerdict, t: Translate): string {
  return isComputerOff(verdict)
    ? t('agents.sections.offline', 'Offline')
    : verdictDisplayLabel(verdict, t)
}

export function verdictDisplayLabel(verdict: ConnectionVerdict, t: Translate): string {
  if (isConnectionOutage(verdict) && verdict.hint) {
    return t('connection.connectionHealth.labelWithHint', '{{label}} — {{hint}}', {
      label: verdict.label,
      hint: verdict.hint
    })
  }
  return verdict.label
}
