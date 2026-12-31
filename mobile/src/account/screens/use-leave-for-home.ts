import { useCallback } from 'react'
import { useFocusEffect, useRouter } from 'expo-router'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { PAIRING_SUCCESS_HOLD_MS } from '../../pairing/pairing-visuals'
import { triggerSuccess } from '../../platform/haptics/haptics'
import { accountOn, usePhoneAccountState, type PhoneAccountOn } from '../phone-account'

/** Goes Home once the account no longer fits the screen, whichever way that came: a finished sign-in, a sign-out, or the switch going off. */
export function useLeaveForHome(leave: boolean): void {
  const router = useRouter()
  useFocusEffect(
    useCallback(() => {
      if (leave) {
        router.dismissTo('/')
      }
    }, [leave, router])
  )
}

/** What the sign-in screens show; null while there is nothing to sign in to, or not known yet. A finished sign-in stays a moment, for `AccountSignedIn`. */
export function useSignInScreen(): PhoneAccountOn | null {
  const state = usePhoneAccountState()
  const on = accountOn(state)
  const signedIn = Boolean(on?.account)
  const seen = useShownAfter(signedIn, PAIRING_SUCCESS_HOLD_MS)
  useFocusEffect(
    useCallback(() => {
      if (signedIn) {
        triggerSuccess()
      }
    }, [signedIn])
  )
  useLeaveForHome(state === 'off' || seen)
  return on
}
