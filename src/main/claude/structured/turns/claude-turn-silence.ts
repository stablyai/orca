import { AGENT_SESSION_TURN_SILENCE_MS } from '#shared/agent-session/agent-session-turn-activity-wire'

const STEP_MS = 60_000
/** More than a busy process delays a timer: the computer slept, or its clock was set. */
const CLOCK_JUMP_MS = 5_000

/** Says once nothing at all has come for the whole time, and knows no reasons: the reader's own line
 *  does. Counted in whole minutes the computer was awake, so an error only ever makes it later. */
export function createClaudeTurnSilence(deps: {
  turnRuns: () => boolean
  onSilent: (silent: boolean) => void
}): {
  /** Any sign of life, also one no row shows: hidden thinking still counts its tokens. */
  alive: () => void
  stop: () => void
} {
  let quietMinutes = 0
  let silent = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const startAnew = (): void => {
    // The minute already running is not a whole one.
    quietMinutes = timer ? -1 : 0
    if (silent) {
      silent = false
      deps.onSilent(false)
    }
  }
  const step = (): void => {
    const due = Date.now() + STEP_MS
    timer = setTimeout(() => {
      const jumped = Math.abs(Date.now() - due) > CLOCK_JUMP_MS
      timer = null
      if (!deps.turnRuns()) {
        return startAnew()
      }
      if (jumped) {
        startAnew()
      } else {
        quietMinutes += 1
      }
      if (!silent && quietMinutes * STEP_MS >= AGENT_SESSION_TURN_SILENCE_MS) {
        silent = true
        deps.onSilent(true)
      }
      step()
    }, STEP_MS)
    timer.unref?.()
  }
  return {
    alive: () => {
      startAnew()
      if (!timer) {
        step()
      }
    },
    stop: () => {
      if (timer) {
        clearTimeout(timer)
      }
      timer = null
      silent = false
    }
  }
}
