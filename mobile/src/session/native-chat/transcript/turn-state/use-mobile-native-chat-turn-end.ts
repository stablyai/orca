import { useCallback, useState } from 'react'
import type { NativeChatTurnStatus } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'

const NONE: ReadonlySet<string> = new Set()

type TurnEnd = {
  scopeKey: string
  working: boolean
  /** The turn last seen running, until it settles. */
  live: string | undefined
  ends: number
  keptOpen: ReadonlySet<string>
}

/** Turns that end while this chat shows: how many have, and which stay open for a reader up in them. */
export function useMobileNativeChatTurnEnd({
  scopeKey,
  isWorking,
  activeTurnKey,
  completedByTurn,
  readerAway
}: {
  scopeKey: string
  isWorking: boolean
  activeTurnKey: string
  completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  readerAway: boolean
}): {
  turnEnds: number
  keptOpenTurnKeys: ReadonlySet<string>
  closeKeptTurn: (turnKey: string) => void
  closeKeptTurns: () => void
} {
  const [stored, setStored] = useState<TurnEnd>(() => ({
    scopeKey,
    working: isWorking,
    live: isWorking ? activeTurnKey : undefined,
    ends: 0,
    keptOpen: NONE
  }))
  let turn = stored
  if (turn.scopeKey !== scopeKey) {
    turn = { scopeKey, working: false, live: undefined, ends: 0, keptOpen: NONE }
  }
  const isSettled = (turnKey: string) => completedByTurn[turnKey]?.workedSeconds != null
  const settled = turn.live !== undefined && isSettled(turn.live)
  const running = isWorking && !isSettled(activeTurnKey) ? activeTurnKey : undefined
  const live = running ?? (settled ? undefined : turn.live)
  if (turn !== stored || turn.working !== isWorking || turn.live !== live) {
    const ended = settled || (turn.working && !isWorking)
    turn = {
      scopeKey,
      working: isWorking,
      live,
      ends: turn.ends + (ended ? 1 : 0),
      keptOpen:
        settled && readerAway && turn.live !== undefined
          ? new Set(turn.keptOpen).add(turn.live)
          : turn.keptOpen
    }
    setStored(turn)
  }
  const closeKeptTurn = useCallback((turnKey: string) => {
    setStored((was) => {
      const keptOpen = new Set(was.keptOpen)
      return keptOpen.delete(turnKey) ? { ...was, keptOpen } : was
    })
  }, [])
  const closeKeptTurns = useCallback(
    () => setStored((was) => (was.keptOpen.size > 0 ? { ...was, keptOpen: NONE } : was)),
    []
  )
  return { turnEnds: turn.ends, keptOpenTurnKeys: turn.keptOpen, closeKeptTurn, closeKeptTurns }
}
