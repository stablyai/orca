import { useCallback } from 'react'
import { useFocusEffect, useRouter } from 'expo-router'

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
