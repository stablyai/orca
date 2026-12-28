import { useCallback, useState } from 'react'
import { useBackClaim } from './use-back-claim.web'

/** The app turns off its own swipe while a page claims Back, so holding the claim holds the screen. */
export function useHoldScreen(held: boolean): () => void {
  const [released, setReleased] = useState(false)
  useBackClaim(held && !released ? () => true : null)
  return useCallback(() => setReleased(true), [])
}
