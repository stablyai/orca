import { useEffect, useLayoutEffect, type Dispatch, type SetStateAction } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type { NativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'

/** The fade (180 ms), with room for a late first frame; nothing shows by then. */
const LEAVE_MS = 250
/** Quiet turns fading out, each with the live line it last showed. */
export type NativeChatLeavingTurns = ReadonlyMap<string, NativeChatLiveLine | null>
export const NO_LEAVING_TURNS: NativeChatLeavingTurns = new Map()
type WatchedTurn = { key: string; line: NativeChatLiveLine | null; fades: boolean }
/** The turn a chat last showed working, until it settles quiet. */
export type NativeChatTurnWatch = {
  read: () => WatchedTurn | null
  note: (turn: WatchedTurn | null) => void
}

function endedLine(line: NativeChatLiveLine): NativeChatLiveLine {
  return line.endedAt === undefined ? { ...line, endedAt: Date.now() } : line
}

export function createNativeChatTurnWatch(): NativeChatTurnWatch {
  let watched: WatchedTurn | null = null
  return {
    read: () => watched,
    note: (turn) => {
      watched = turn
    }
  }
}

/** Marks, in `leaving`, a quiet turn that settled while this chat showed it working, so it draws a
 *  moment longer and fades out as it stood instead of vanishing. A turn already quiet when the
 *  chat opens just isn't drawn, and with reduced motion one goes at once. */
export function useNativeChatQuietTurnLeave({
  quietTurnKeys,
  liveTurnKey,
  liveLine,
  turnEnded,
  watch,
  working,
  leaving,
  setLeaving
}: {
  quietTurnKeys: ReadonlySet<string>
  liveTurnKey: string | undefined
  liveLine: NativeChatLiveLine | null
  /** The turn is over and only held open until it folds: its line's clock stands. */
  turnEnded: boolean
  watch: NativeChatTurnWatch
  working: boolean
  leaving: NativeChatLeavingTurns
  setLeaving: Dispatch<SetStateAction<NativeChatLeavingTurns>>
}): void {
  const reduceMotion = usePrefersReducedMotion()
  // The build that settled it read `watch` and drew it leaving; from here `leaving` keeps it so.
  useLayoutEffect(() => {
    // Before taking the next live turn, which can start in the same render the watched one settles.
    const last = watch.read()
    if (last !== null && quietTurnKeys.has(last.key)) {
      watch.note(null)
      if (last.fades) {
        // Always a new Map, even if the key is still fading from an earlier settlement: the new
        // identity restarts the leave timer below. This can't loop, since a turn is only watched
        // while it isn't quiet, so each write needs a real not-quiet to quiet transition.
        setLeaving((turns) => {
          const next = new Map(turns)
          // Reduced motion may have just turned on: a new Map alone redraws without the turn.
          return reduceMotion ? next : next.set(last.key, last.line && endedLine(last.line))
        })
      }
    }
    // Why: never watch a turn that is already quiet. The chat can still read working over a turn
    // that just settled quiet; re-arming on it would mark it leaving again on every rebuild, and
    // in a layout effect that loops (React #185).
    if (working && liveTurnKey !== undefined && !quietTurnKeys.has(liveTurnKey)) {
      // The turn's bar holds the waiting line, so none stands at the end.
      const line = liveLine?.waitingFor === null ? liveLine : null
      watch.note({
        key: liveTurnKey,
        line: line && turnEnded ? endedLine(line) : line,
        fades: !reduceMotion
      })
    } else if (!working && last?.line && watch.read() !== null) {
      // It can still turn quiet once its unloaded start loads, long after its line went.
      watch.note({ ...last, line: null })
    }
  }, [liveLine, liveTurnKey, quietTurnKeys, reduceMotion, setLeaving, turnEnded, watch, working])
  // Once the last one has faded, they all go.
  useEffect(() => {
    if (leaving.size === 0) {
      return
    }
    const timer = setTimeout(() => setLeaving(NO_LEAVING_TURNS), LEAVE_MS)
    return () => clearTimeout(timer)
  }, [leaving, setLeaving])
}
