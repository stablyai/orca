import { useCallback, useRef, useState } from 'react'
import { useRouter } from 'expo-router'
import {
  isPairingInviteFresh,
  type PairingOffer
} from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { ConnectionLogEntry } from '../diagnostics/connection/connection-log-types'
import { formatConnectionLogHistory } from '../diagnostics/connection-diagnostics-report'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  loadMobileOnboardingSteps,
  mobileOnboardingDestination
} from '../onboarding/mobile-onboarding-plan'
import { triggerError, triggerSuccess } from '../platform/haptics/haptics'
import { useRefreshHostClient } from '../transport/connection/host-client-hooks'
import { expiredCodeMessage } from './expired-code-message'
import { describePairingFailure, newCodeNeeded, type PairingFailure } from './pairing-failure'
import { PAIRING_SUCCESS_HOLD_MS, waitForBeat } from './pairing-visuals'
import {
  startPreProfilePairing,
  type PreProfilePairingAttempt
} from './pre-profile-pairing-coordinator'

// Bound each stage at ~25s (one connect timeout plus retry) so broken routes show an actionable error/log; live RPC retries indefinitely.
const PAIRING_STAGE_TIMEOUT_MS = 25_000

type FirstPairing =
  | { at: 'idle' | 'connecting' | 'paired' }
  | { at: 'failed'; failure: PairingFailure }

/** Pairs this phone with the computer behind a code, then moves on into the app. */
export function useFirstPairing(initially: 'idle' | 'connecting' = 'idle') {
  const t = useMobileTranslation()
  const router = useRouter()
  const refreshHostClient = useRefreshHostClient()
  const [state, setState] = useState<FirstPairing>({ at: initially })
  const mountedRef = useRef(true)
  const attemptRef = useRef<PreProfilePairingAttempt | null>(null)
  const offerRef = useRef<PairingOffer | null>(null)

  /** For leaving the screen: a pairing that finishes on the way out is not kept. */
  const stop = useCallback(() => {
    attemptRef.current?.dispose()
    attemptRef.current = null
  }, [])

  // Dispose pairing on route detach: attempts can outlive the visible screen, before passive cleanup.
  const rootRef = useCallback(
    (node: unknown): void => {
      mountedRef.current = node !== null
      if (node === null) {
        stop()
      }
    },
    [stop]
  )

  const fail = useCallback((failure: PairingFailure) => {
    triggerError()
    setState({ at: 'failed', failure })
  }, [])

  const reset = useCallback(() => {
    stop()
    setState({ at: 'idle' })
  }, [stop])

  async function pair(offer: PairingOffer) {
    stop()
    offerRef.current = offer
    setState({ at: 'connecting' })
    const logs: ConnectionLogEntry[] = []
    const attempt = startPreProfilePairing({
      offer,
      timeoutMs: PAIRING_STAGE_TIMEOUT_MS,
      connectOptions: { onLog: (entry) => logs.push(entry) }
    })
    attemptRef.current = attempt
    const isCurrent = () => mountedRef.current && attemptRef.current === attempt
    try {
      const { hostId } = await attempt.result
      if (!isCurrent()) {
        return
      }
      // Re-pair reuses host id; close cached client so it reloads the persisted endpoint/relay (STA-1840).
      refreshHostClient(hostId)
      setState({ at: 'paired' })
      triggerSuccess()
      const [onboardingSteps] = await Promise.all([
        loadMobileOnboardingSteps(),
        waitForBeat(PAIRING_SUCCESS_HOLD_MS)
      ])
      if (isCurrent()) {
        router.replace(mobileOnboardingDestination(onboardingSteps, hostId))
      }
    } catch (error) {
      if (!isCurrent()) {
        return
      }
      console.warn('[pair] connect failed', error)
      const failure = describePairingFailure(error, attempt.timedOut, t)
      const log = logs.length > 0 ? formatConnectionLogHistory(logs) : null
      fail({ ...failure, details: [failure.details, log].filter(Boolean).join('\n\n') || null })
    }
  }

  function retry() {
    const offer = offerRef.current
    if (!offer || (offer.relay && !isPairingInviteFresh(offer.relay.inviteExpiresAt, Date.now()))) {
      fail(newCodeNeeded(expiredCodeMessage(t)))
      return
    }
    void pair(offer)
  }

  return { state, rootRef, pair, retry, fail, reset, stop }
}
