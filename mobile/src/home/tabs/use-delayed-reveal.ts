import { useEffect, useState } from 'react'

const REVEAL_DELAY_MS = 150

/** Placeholders keep their room invisibly at first, so a fast or cached load never flashes them. */
export function useDelayedReveal(waiting: boolean): boolean {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (!waiting || revealed) {
      return undefined
    }
    const timer = setTimeout(() => setRevealed(true), REVEAL_DELAY_MS)
    return () => clearTimeout(timer)
  }, [waiting, revealed])
  return revealed
}
