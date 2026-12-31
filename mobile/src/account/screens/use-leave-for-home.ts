import { useCallback, useEffect, useRef } from 'react'
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { PAIRING_SUCCESS_HOLD_MS } from '../../pairing/pairing-visuals'
import { triggerSuccess } from '../../platform/haptics/haptics'
import { useAccountComputersRefresh, useOnlyComputer } from '../computers/use-account-computers'
import { accountOn, usePhoneAccountState, type PhoneAccountOn } from '../phone-account'

// On a slow connection Home is the better place to wait.
const LIST_WAIT_MS = 3000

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

/** What the sign-in screens show; null while there is nothing to sign in to, or not known yet. A finished sign-in stays a moment, for `AccountSignedIn`, then goes Home, or on to the only computer. */
export function useSignInScreen(): PhoneAccountOn | null {
  const router = useRouter()
  const focused = useIsFocused()
  const state = usePhoneAccountState()
  const on = accountOn(state)
  const signedIn = Boolean(on?.account)
  const signedOut = Boolean(on) && !signedIn
  const seen = useShownAfter(signedIn, PAIRING_SUCCESS_HOLD_MS)
  const waited = useShownAfter(signedIn, LIST_WAIT_MS)
  const only = useOnlyComputer()
  useAccountComputersRefresh(signedIn, true)
  // Only a sign-in that ended on this screen, and once: not one that Back or a restart finds.
  const justSignedIn = useRef(false)
  useEffect(() => {
    if (!focused || signedOut) {
      justSignedIn.current = focused
    }
  }, [focused, signedOut])
  useFocusEffect(
    useCallback(() => {
      if (signedIn && justSignedIn.current) {
        triggerSuccess()
      }
    }, [signedIn])
  )
  useLeaveForHome(state === 'off')
  useFocusEffect(
    useCallback(() => {
      const key = justSignedIn.current ? only : null
      if (!seen || (key === undefined && !waited)) {
        return
      }
      justSignedIn.current = false
      // Over Home, so Back leads to the list.
      router.dismissTo('/')
      if (key) {
        router.push({ pathname: '/open-computer', params: { key } })
      }
    }, [seen, waited, only, router])
  )
  return on
}
