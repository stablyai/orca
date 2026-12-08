/**
 * This run's effective Stage 2 auto-move state, for splitting move outcomes by it in the daily
 * snapshot. Only the state leaves: never the install id or the rollout bucket behind it.
 */
import { wslMoveAutoMovesBridgeProjects } from '../../shared/wsl-move/wsl-move-rollout-stage'

/** `rollout_in` / `rollout_out`: a percent rollout that does or doesn't reach this install. */
export type WslMoveAutoMoveState = 'off' | 'on' | 'rollout_in' | 'rollout_out'

// TODO(#60251): once the remote policy drives Stage 2, read its launch value and this install's
// answer (wsl-move-auto-move-policy) so a percent rollout reports rollout_in / rollout_out.
// That PR changes wslMoveAutoMovesBridgeProjects' signature, so this call fails to build until wired.
export function wslMoveAutoMoveState(): WslMoveAutoMoveState {
  return wslMoveAutoMovesBridgeProjects() ? 'on' : 'off'
}
