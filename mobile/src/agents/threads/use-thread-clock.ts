import { useEffect, useState } from 'react'
import { useNow } from '../../hooks/use-now'
import { watchThreadWakes } from './thread-snooze-deadlines'

const TICK_MS = 30_000

/** The lists' 30 s clock, which also ticks as a snooze ends, so a thread wakes on time without its computer. */
export function useThreadClock(active: boolean): number {
  const now = useNow(TICK_MS, active)
  const [woke, setWoke] = useState(0)
  useEffect(() => (active ? watchThreadWakes(setWoke) : undefined), [active])
  // Only ever a little ahead: the phone's clock can be set back.
  return woke > now && woke - now <= TICK_MS ? woke : now
}
