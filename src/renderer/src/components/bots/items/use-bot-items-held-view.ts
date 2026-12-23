import { useState } from 'react'

/**
 * What an Items panel lists: `latest`, or, while a filter change's own read is out, the view the change
 * replaces, so the rows, counts and header buttons change once instead of emptying in between. Call `hold`
 * with the change. A failed read isn't `loading`: it shows, to say so.
 */
export function useBotItemsHeldView<View extends object>(
  latest: View,
  loading: boolean
): { view: View; hold: () => void } {
  const [held, setHeld] = useState<View | null>(null)
  if (held !== null && !loading) {
    setHeld(null)
  }
  const view = loading && held !== null ? held : latest
  return { view, hold: () => setHeld(view) }
}
