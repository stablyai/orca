import type { Translate } from '@/i18n/use-translate'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import { relayClockSkewMessage } from './relay-clock-skew-message'
import type { relaySignInPrompt } from './relay-sign-in-prompt'

type RelayMintFailureCopy = { title: string; body: string }

export function relayMintRetryingCopy(t: Translate): RelayMintFailureCopy {
  return {
    title: t(
      'auto.components.mobile.MobileRelayMintFailureNotice.retryingTitle',
      'Retrying Orca Relay…'
    ),
    body: t(
      'auto.components.mobile.MobileRelayMintFailureNotice.retryingBody',
      'Creating a new pairing code. This can take a moment over a remote connection.'
    )
  }
}

export function relayMintFailureCopy(
  failure: MobileRelayMintFailure,
  signInPrompt: ReturnType<typeof relaySignInPrompt>,
  t: Translate
): RelayMintFailureCopy {
  if (failure.stage === 'provider_missing') {
    return {
      title: t(
        'auto.components.mobile.MobileRelayMintFailureNotice.unavailableTitle',
        'Orca Relay isn’t available on this desktop.'
      ),
      body: lanOnlyBody(t)
    }
  }
  if (signInPrompt === 'expired') {
    return {
      title: t(
        'auto.components.mobile.MobileRelayMintFailureNotice.reconnectTitle',
        'Your Orca account session expired.'
      ),
      body: t(
        'auto.components.mobile.MobileRelayMintFailureNotice.reconnectBody',
        'Sign in again to use Orca Relay, or use LAN to pair over Tailscale or the same Wi‑Fi.'
      )
    }
  }
  if (signInPrompt === 'sign-in') {
    return {
      title: t(
        'auto.components.mobile.MobileRelayMintFailureNotice.signInTitle',
        'Orca Relay needs an Orca account.'
      ),
      body: t(
        'auto.components.mobile.MobileRelayMintFailureNotice.signInBody',
        'Sign in under Settings > Orca Account to use Orca Relay, or use LAN to pair over Tailscale or the same Wi‑Fi.'
      )
    }
  }
  if (failure.code === 'relay_not_entitled') {
    return {
      title: t(
        'auto.components.mobile.MobileRelayMintFailureNotice.notEntitledTitle',
        'Orca Relay isn’t included with this Orca account.'
      ),
      body: lanOnlyBody(t)
    }
  }
  return {
    title: t(
      'auto.components.mobile.MobileRelayMintFailureNotice.title',
      'Couldn’t create a Relay pairing code.'
    ),
    body: retryBody(failure, t)
  }
}

function lanOnlyBody(t: Translate): string {
  return t(
    'auto.components.mobile.MobileRelayMintFailureNotice.unavailableBody',
    'Use LAN to pair over Tailscale or the same Wi‑Fi.'
  )
}

function retryBody(failure: MobileRelayMintFailure, t: Translate): string {
  if (failure.code === 'relay_rate_limited') {
    return t(
      'auto.components.mobile.MobileRelayMintFailureNotice.rateLimitedBody',
      'Orca Relay is busy. Wait a minute and retry, or use LAN to pair over Tailscale or the same Wi‑Fi.'
    )
  }
  if (failure.code === 'relay_clock_skew' && failure.clockOffsetMs !== undefined) {
    return relayClockSkewMessage(failure.clockOffsetMs, t)
  }
  if (failure.code === 'relay_tls_untrusted') {
    return t(
      'auto.components.mobile.MobileRelayMintFailureNotice.certificateBody',
      'Orca couldn’t verify the server’s certificate. Try another network or use LAN to pair over Tailscale or the same Wi‑Fi.'
    )
  }
  return t(
    'auto.components.mobile.MobileRelayMintFailureNotice.body',
    'Retry, or use LAN to pair over Tailscale or the same Wi‑Fi.'
  )
}
