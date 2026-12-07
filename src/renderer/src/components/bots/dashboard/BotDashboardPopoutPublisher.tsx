import { useEffect, useRef } from 'react'
import { useBotBoardSnapshot } from './bot-board-card-sources'
import { useBotDashboardFacts } from './use-bot-dashboard-facts'

// The Agent Dashboard's pace: bursts of status writes collapse into one publish.
const PUBLISH_THROTTLE_MS = 250

/** Mounted only while the Bots board pop-out is open: reads the board here and sends it there. */
export function BotDashboardPopoutPublisher(): React.JSX.Element {
  const { facts, groups } = useBotDashboardFacts()
  const { snapshot, sources } = useBotBoardSnapshot(facts, groups)
  const latest = useRef(snapshot)
  const lastPublishAt = useRef(0)

  // Leading + trailing throttle: a newer board replaces the pending trailing publish.
  useEffect(() => {
    latest.current = snapshot
    const publish = (): void => {
      lastPublishAt.current = Date.now()
      void window.api.dashboard.publishBotSnapshot?.(latest.current)
    }
    const wait = PUBLISH_THROTTLE_MS - (Date.now() - lastPublishAt.current)
    if (wait <= 0) {
      publish()
      return
    }
    const timer = setTimeout(publish, wait)
    return () => clearTimeout(timer)
  }, [snapshot])

  // A mounting pop-out asks for a fresh board; its replayed one may be stale.
  useEffect(
    () =>
      window.api.dashboard.onBotSnapshotRequested?.(() => {
        lastPublishAt.current = Date.now()
        void window.api.dashboard.publishBotSnapshot?.(latest.current)
      }),
    []
  )
  return <>{sources}</>
}
