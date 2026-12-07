import { useEffect, useMemo, useRef } from 'react'
import { BOT_BOARD_MAX_CARDS } from '../../../../../shared/bots/bot-board-snapshot'
import { useBotBoardSnapshot } from './bot-board-card-sources'
import { useBotDashboardFacts } from './use-bot-dashboard-facts'

// The Agent Dashboard's pace: bursts of status writes collapse into one publish.
const PUBLISH_THROTTLE_MS = 250

/** Mounted only while the Bots board pop-out is open: reads the board here and sends it there. */
export function BotDashboardPopoutPublisher(): React.JSX.Element {
  const { facts, groups } = useBotDashboardFacts()
  const { snapshot: board, sources } = useBotBoardSnapshot(facts, groups)
  // A roster past the relay's cap still updates: its first cards travel.
  const snapshot = useMemo(
    () =>
      board.cards.length > BOT_BOARD_MAX_CARDS
        ? { ...board, cards: board.cards.slice(0, BOT_BOARD_MAX_CARDS) }
        : board,
    [board]
  )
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
