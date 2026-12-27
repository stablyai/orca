import { useState } from 'react'

/**
 * What an Items panel lists: `latest`, or, while a filter change's own read is out, the view the change
 * replaces, so the rows, counts and header buttons change once instead of emptying in between. Call `hold`
 * with the change. A failed read isn't `loading`: it shows, to say so. While `isHeld`, the view's own read
 * may be closed: offer no more of its pages.
 */
export function useBotItemsHeldView<View extends object>(
  latest: View,
  loading: boolean
): { view: View; isHeld: boolean; hold: () => void } {
  const [held, setHeld] = useState<View | null>(null)
  if (held !== null && !loading) {
    setHeld(null)
  }
  const isHeld = loading && held !== null
  const view = isHeld ? held : latest
  return { view, isHeld, hold: () => setHeld(view) }
}
