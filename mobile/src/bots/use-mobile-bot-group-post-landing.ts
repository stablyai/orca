import {
  createContext,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState
} from 'react'
import type { BotGroupRoomRow } from '../../../src/shared/bots/groups/bot-group-room-order'

export type MobileBotGroupPostTarget = { postId: string }

const LANDED_MS = 2_000
const SPACE_ABOVE = 8

export type MobileBotGroupRowPlaces = {
  /** A row's top in the transcript, as each layout reports it. */
  note: (rowId: string, y: number) => void
  landedId: string | null
}

export const MobileBotGroupRowPlacesContext = createContext<MobileBotGroupRowPlaces | null>(null)

function rowOf(rows: readonly BotGroupRoomRow[], postId: string): BotGroupRoomRow | undefined {
  const answers = (row: BotGroupRoomRow) => row.turns.some((turn) => turn.operationId === postId)
  return (
    rows.find((row) => !row.detached && row.id === postId) ??
    rows.find((row) => row.detached && answers(row)) ??
    rows.find(answers)
  )
}

/** Scrolls to the post a link or search names, loading older pages until it is there. */
export function useMobileBotGroupPostLanding({
  target,
  rows,
  ready,
  hasEarlier,
  onLoadEarlier,
  onSettled,
  leaveEnd,
  scrollTo
}: {
  target: MobileBotGroupPostTarget | null
  rows: readonly BotGroupRoomRow[]
  ready: boolean
  hasEarlier: boolean
  onLoadEarlier: () => void
  /** The target was shown, or isn't in this room. */
  onSettled: (found: boolean) => void
  leaveEnd: () => void
  scrollTo: (y: number) => void
}): MobileBotGroupRowPlaces {
  const places = useRef(new Map<string, number>())
  const [landedId, setLandedId] = useState<string | null>(null)
  const show = useEffectEvent((rowId: string) => {
    const y = places.current.get(rowId)
    if (y !== undefined) {
      leaveEnd()
      scrollTo(Math.max(0, y - SPACE_ABOVE))
    }
  })
  const land = useEffectEvent(({ postId }: MobileBotGroupPostTarget) => {
    const row = rowOf(rows, postId)
    if (row) {
      setLandedId(row.id)
      show(row.id)
      onSettled(true)
    } else if (hasEarlier) {
      onLoadEarlier()
    } else {
      onSettled(false)
    }
  })
  useEffect(() => {
    if (ready && target) {
      land(target)
    }
  }, [ready, target, rows])
  useEffect(() => {
    if (landedId === null) {
      return
    }
    const timer = setTimeout(() => setLandedId(null), LANDED_MS)
    return () => clearTimeout(timer)
  }, [landedId])
  const landed = useRef(landedId)
  useEffect(() => {
    landed.current = landedId
    if (landedId !== null) {
      show(landedId)
    }
  }, [landedId])
  const [moved, setMoved] = useState(0)
  // Rows above still take their height after the first scroll, so a landed row is followed.
  useEffect(() => {
    if (landed.current !== null) {
      show(landed.current)
    }
  }, [moved])
  const note = useCallback((rowId: string, y: number) => {
    places.current.set(rowId, y)
    if (landed.current === rowId) {
      setMoved((count) => count + 1)
    }
  }, [])
  return useMemo(() => ({ note, landedId }), [note, landedId])
}
