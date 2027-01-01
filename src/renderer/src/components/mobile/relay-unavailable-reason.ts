import type { Translate } from '@/i18n/use-translate'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import type { MobileRelayStatusDetail } from '#shared/remote-runtime/relay/mobile-relay-status'
import { relayClockSkewMessage } from './relay-clock-skew-message'

/** Null for a reason this version has no copy for, such as one from a newer peer. */
function knownReason(
  reason: string,
  clockOffsetMs: number | undefined,
  t: Translate
): string | null {
  switch (reason) {
    case 'network':
      return t(
        'auto.components.mobile.relayUnavailableReason.network',
        'Orca couldn’t connect to Relay. Check your network connection or DNS, or use LAN.'
      )
    case 'connect_timeout':
    case 'control_connect_timeout':
    case 'control_request_timeout':
      return t(
        'auto.components.mobile.relayUnavailableReason.timeout',
        'The Relay service didn’t respond in time. Check your network connection, or use LAN.'
      )
    case 'tls_untrusted':
      return t(
        'auto.components.mobile.MobileRelayMintFailureNotice.certificateBody',
        'Orca couldn’t verify the server’s certificate. Try another network or use LAN to pair over Tailscale or the same Wi‑Fi.'
      )
    case 'proxy_policy_unavailable':
      return t(
        'auto.components.mobile.relayUnavailableReason.proxy',
        'Orca couldn’t apply your proxy settings, so it didn’t connect to Relay. Check your proxy settings, or use LAN.'
      )
    case 'rate_limited':
      return t(
        'auto.components.mobile.MobileRelayMintFailureNotice.rateLimitedBody',
        'Orca Relay is busy. Wait a minute and retry, or use LAN to pair over Tailscale or the same Wi‑Fi.'
      )
    case 'signed_out':
      return t(
        'auto.components.mobile.MobileRelayMintFailureNotice.reconnectBody',
        'Sign in again to use Orca Relay, or use LAN to pair over Tailscale or the same Wi‑Fi.'
      )
    case 'not_entitled':
      return t(
        'auto.components.mobile.MobileRelayMintFailureNotice.notEntitledTitle',
        'Orca Relay isn’t included with this Orca account.'
      )
    case 'clock_skew':
      return clockOffsetMs === undefined ? null : relayClockSkewMessage(clockOffsetMs, t)
  }
  const status = /^director_[a-z_]+_(\d{3})$/.exec(reason)?.[1]
  if (status) {
    return t(
      'auto.components.mobile.relayUnavailableReason.serverError',
      'The Relay service returned an error (HTTP {{status}}). Try again later, or use LAN.',
      { status }
    )
  }
  if (/^control_(closed|error)/.test(reason)) {
    return t(
      'auto.components.mobile.relayUnavailableReason.connectionClosed',
      'Orca’s connection to the Relay service closed. Try again later, or use LAN.'
    )
  }
  return null
}

export function relayOfflineReason(detail: MobileRelayStatusDetail, t: Translate): string {
  return (
    knownReason(detail.reason ?? '', detail.clockOffsetMs, t) ??
    t(
      'auto.components.mobile.relayUnavailableReason.unknown',
      'Orca Relay isn’t connected right now. Try again later, or use LAN.'
    )
  )
}

export function relayMintFailureReason(failure: MobileRelayMintFailure, t: Translate): string {
  if (failure.stage === 'provider_missing') {
    return t(
      'auto.components.mobile.MobileRelayMintFailureNotice.unavailableTitle',
      'Orca Relay isn’t available on this desktop.'
    )
  }
  return (
    knownReason(failure.code.replace(/^relay_/, ''), failure.clockOffsetMs, t) ??
    t(
      'auto.components.mobile.MobileRelayMintFailureNotice.title',
      'Couldn’t create a Relay pairing code.'
    )
  )
}
