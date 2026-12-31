import { createContext, useEffect, useEffectEvent, useState } from 'react'
import { botGroupRowHolds, type BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'

export type MobileBotGroupPostTarget = { postId: string }

const LANDED_MS = 2_000

/** The row a link or search just went to, tinted for a moment. */
export const MobileBotGroupLandedContext = createContext<string | null>(null)

function rowOf(rows: readonly BotGroupRoomRow[], postId: string): BotGroupRoomRow | undefined {
  const answers = (row: BotGroupRoomRow) => botGroupRowHolds(row, postId)
  return (
    rows.find((row) => !row.detached && row.id === postId) ??
    rows.find((row) => row.detached && answers(row)) ??
    rows.find(answers)
  )
}

/** Goes to the post a link or search names, loading older pages until it is there; returns its row. */
export function useMobileBotGroupPostLanding({
  target,
  rows,
  hasEarlier,
  onLoadEarlier,
  onSettled,
  goTo
}: {
  target: MobileBotGroupPostTarget | null
  rows: readonly BotGroupRoomRow[]
  hasEarlier: boolean
  onLoadEarlier: () => void
  /** The target was shown, or isn't in this room. */
  onSettled: (found: boolean) => void
  goTo: (rowId: string) => void
}): string | null {
  const [landedId, setLandedId] = useState<string | null>(null)
  const land = useEffectEvent(({ postId }: MobileBotGroupPostTarget) => {
    const row = rowOf(rows, postId)
    if (row) {
      setLandedId(row.id)
      goTo(row.id)
      onSettled(true)
    } else if (hasEarlier) {
      onLoadEarlier()
    } else {
      onSettled(false)
    }
  })
  useEffect(() => {
    if (target) {
      land(target)
    }
  }, [target, rows])
  useEffect(() => {
    if (landedId === null) {
      return
    }
    const timer = setTimeout(() => setLandedId(null), LANDED_MS)
    return () => clearTimeout(timer)
  }, [landedId])
  return landedId
}
