import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentCliUpdateCardWait,
  dismissAgentCliUpdateCardOffer,
  readAgentCliUpdateCardMemory,
  subscribeAgentCliUpdateCardMemory,
  type AgentCliUpdateCardMemory
} from './agent-cli-update-card-offer'

/** When the card may offer these releases: `wait` is 0 for now, null when the user saw them all. */
export function useAgentCliUpdateOffer(offerKeys: readonly string[]): {
  wait: number | null
  /** Counts these releases as seen, here and in every window, and starts the daily wait. */
  dismissOffer: (seen: readonly string[]) => void
} {
  const [memory, setMemory] = useState<AgentCliUpdateCardMemory>(readAgentCliUpdateCardMemory)
  const [clock, setClock] = useState(() => Date.now())
  const wait = useMemo(
    () => agentCliUpdateCardWait(offerKeys, memory, clock),
    [offerKeys, memory, clock]
  )

  // Sync dismissal memory written in another window so acting there clears this card immediately.
  useEffect(
    () =>
      subscribeAgentCliUpdateCardMemory((next) => {
        setMemory(next)
        setClock(Date.now())
      }),
    []
  )

  // Wakes the card once its daily wait is over; reads the real clock in case `clock` went stale.
  useEffect(() => {
    if (wait === null || wait === 0) {
      return
    }
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      agentCliUpdateCardWait(offerKeys, memory, Date.now()) ?? 0
    )
    return () => window.clearTimeout(timer)
  }, [wait, offerKeys, memory])

  const dismissOffer = useCallback((seen: readonly string[]): void => {
    const next = dismissAgentCliUpdateCardOffer(seen)
    setMemory(next)
    setClock(next.closedAt)
  }, [])
  return { wait, dismissOffer }
}
