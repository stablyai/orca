import { useCallback, useEffect, useState } from 'react'

// A dial needs a moment to land, and one that fails at once would leave the button looking dead.
const REDIAL_MS = 2_000

/** A Reconnect and its answer: `redialing` from the tap until the dial has had time to land. */
export function useRedial(reconnect: (() => void) | null) {
  const [redialing, setRedialing] = useState(false)
  useEffect(() => {
    if (!redialing) {
      return undefined
    }
    const timer = setTimeout(() => setRedialing(false), REDIAL_MS)
    return () => clearTimeout(timer)
  }, [redialing])
  const redial = useCallback(() => {
    setRedialing(true)
    reconnect?.()
  }, [reconnect])
  return { redialing, redial }
}
