import {
  AGENT_SESSION_TURN_SILENCE_MS,
  type AgentSessionTurnActivity
} from '#shared/agent-session/agent-session-turn-activity-wire'

/** Tells readers when a running turn has gone long without one frame. It never ends anything. */
export function createClaudeTurnSilence(deps: {
  /** The running turn, or null where silence has a known cause: a tool, a compaction, a command. */
  waitingTurn: () => string | null
  setActivity: (activity: AgentSessionTurnActivity | null) => void
}): {
  /** Any frame, also one no row shows: hidden thinking still counts its tokens. */
  frame: () => void
  /** A provider retry says it waits until then, whatever else arrives; null once it is over. */
  waitUntil: (at: number | null) => void
  stop: () => void
} {
  let quietSince = 0
  let heldUntil = 0
  let silentTurn: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  // One timer re-armed on expiry, since a stream brings many frames a second.
  const arm = (ms: number): void => {
    timer = setTimeout(() => {
      timer = null
      const left = Math.max(quietSince, heldUntil) + AGENT_SESSION_TURN_SILENCE_MS - Date.now()
      if (left > 0) {
        // Capped, as a wait the provider announced can end early.
        return arm(Math.min(left, AGENT_SESSION_TURN_SILENCE_MS))
      }
      const turnId = deps.waitingTurn()
      if (turnId !== null) {
        silentTurn = turnId
        deps.setActivity({ turnId, text: '', silent: true })
      }
    }, ms)
    timer.unref?.()
  }
  return {
    frame: () => {
      quietSince = Date.now()
      if (silentTurn !== null) {
        silentTurn = null
        deps.setActivity(null)
      }
      if (!timer) {
        arm(AGENT_SESSION_TURN_SILENCE_MS)
      }
    },
    waitUntil: (at) => {
      heldUntil = at ?? 0
    },
    stop: () => {
      if (timer) {
        clearTimeout(timer)
      }
      timer = null
      silentTurn = null
    }
  }
}
