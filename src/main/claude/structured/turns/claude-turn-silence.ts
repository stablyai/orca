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
  /** A provider retry says it waits until then. */
  waitUntil: (at: number) => void
  stop: () => void
} {
  let quietSince = 0
  let silentTurn: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  // One timer re-armed on expiry, since a stream brings many frames a second.
  const arm = (ms: number): void => {
    timer = setTimeout(() => {
      timer = null
      const left = quietSince + AGENT_SESSION_TURN_SILENCE_MS - Date.now()
      if (left > 0) {
        return arm(left)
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
      quietSince = Math.max(quietSince, at)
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
