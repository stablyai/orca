import { useCallback, useState } from 'react'
import { usePreventRemove } from 'expo-router'
import { useBackClaim } from './use-back-claim.web'

/** Holds the page's own Back button, and by claiming Back the phone's button and swipe, which the app turns off. */
export function useHoldScreen(held: boolean, onHeld?: () => void): () => void {
  const [released, setReleased] = useState(false)
  const allowRemove = usePreventRemove(held, onHeld)
  useBackClaim(
    held && !released
      ? () => {
          onHeld?.()
          return true
        }
      : null
  )
  return useCallback(() => {
    setReleased(true)
    allowRemove()
  }, [allowRemove])
}
