// When the phone polls a cloud bot run's board. Pure, so the rule is tested without timers.

/**
 * The gap between board polls, or false to stop: only while the screen is on top and the run is
 * live, and never after a 403 or 404 (a DM or private-channel run's board is its creator's alone,
 * DESIGN 13.19; a lost grant reads the same).
 */
export function boardPollMs(state: {
  focused: boolean
  live: boolean
  /** The last poll's failure status, if it failed. */
  status?: number | null
}): number | false {
  const refused = state.status === 403 || state.status === 404
  return state.focused && state.live && !refused ? 1_000 : false
}
