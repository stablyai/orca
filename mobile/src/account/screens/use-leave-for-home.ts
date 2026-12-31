import { useCallback } from 'react'
import { useFocusEffect, useRouter } from 'expo-router'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { PAIRING_SUCCESS_HOLD_MS } from '../../pairing/pairing-visuals'
import { triggerSuccess } from '../../platform/haptics/haptics'
import { readOnlyComputer } from '../computers/use-account-computers'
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

/** What the sign-in screens show; null while there is nothing to sign in to, or not known yet. A finished sign-in stays for `AccountSignedIn` until the computers are read, then goes Home, or on to the only one. */
export function useSignInScreen(): PhoneAccountOn | null {
  const router = useRouter()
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
  useLeaveForHome(state === 'off')
  useFocusEffect(
    useCallback(() => {
      if (!seen) {
        return undefined
      }
      let left = false
      void readOnlyComputer()
        .catch(() => null)
        .then((key) => {
          if (left) {
            return
          }
          // Over Home, so Back leads to the list.
          router.dismissTo('/')
          if (key) {
            router.push({ pathname: '/open-computer', params: { key } })
          }
        })
      return () => {
        left = true
      }
    }, [seen, router])
  )
  return on
}
