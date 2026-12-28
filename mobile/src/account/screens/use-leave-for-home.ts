import { useCallback } from 'react'
import { useFocusEffect, useRouter } from 'expo-router'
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

/** What the sign-in screens show; null while there is nothing to sign in to, or not known yet. */
export function useSignInScreen(): PhoneAccountOn | null {
  const state = usePhoneAccountState()
  const on = accountOn(state)
  useLeaveForHome(state === 'off' || Boolean(on?.account))
  return on
}
