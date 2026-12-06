import { useEffect, useRef, useState } from 'react'
import {
  CALM_STATUS_IDLE,
  stepCalmStatusReveal,
  type CalmStatusReveal,
  type CalmStatusSchedule
} from '../../../src/shared/remote-runtime/connection-status/calm-status-reveal'

// Quick revalidations never show, and a shown hint never flashes.
const REFRESH_HINT_SCHEDULE: CalmStatusSchedule = {
  revealDelayMs: 400,
  minVisibleMs: 400,
  healthyHoldMs: 0
}

/**
 * Whether to show the header's refresh line. Pass `isRefetching` of the queries the screen shows:
 * it is false while a screen has no data (that screen spins instead), and stream-backed queries never fetch.
 */
export function useRefreshHint(
  refetching: boolean,
  { immediate = false, owner }: { immediate?: boolean; owner?: string } = {}
): boolean {
  const revealRef = useRef<{ owner: string | undefined; reveal: CalmStatusReveal }>({
    owner,
    reveal: CALM_STATUS_IDLE
  })
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (revealRef.current.owner !== owner) {
      revealRef.current = { owner, reveal: CALM_STATUS_IDLE }
    }
    const step = (): void => {
      const next = stepCalmStatusReveal(
        revealRef.current.reveal,
        { down: refetching, immediate, now: Date.now() },
        REFRESH_HINT_SCHEDULE
      )
      revealRef.current.reveal = next.next
      setVisible(next.visible)
      if (next.recheckInMs !== null) {
        timer = setTimeout(step, Math.max(0, next.recheckInMs))
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    step()
    return () => clearTimeout(timer)
  }, [refetching, immediate, owner])
  return visible
}
