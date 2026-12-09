/**
 * This run's effective Stage 2 auto-move state, for splitting move outcomes by it in the daily
 * snapshot. Only the state leaves: never the install id or the rollout bucket behind it.
 */
import {
  wslMoveAutoMoveEffectivePercent,
  wslMoveAutoMovesBridgeProjectsForInstall
} from '../wsl/host-lifecycle/wsl-move-auto-move-policy'

/** `rollout_in` / `rollout_out`: a percent rollout that does or doesn't reach this install. */
export type WslMoveAutoMoveState = 'off' | 'on' | 'rollout_in' | 'rollout_out'

export function wslMoveAutoMoveStateOf(
  percent: number,
  reachesInstall: boolean
): WslMoveAutoMoveState {
  if (percent <= 0) {
    return 'off'
  }
  if (percent >= 100) {
    return 'on'
  }
  return reachesInstall ? 'rollout_in' : 'rollout_out'
}

/** Reads the same policy state the orchestrator's switch does, with this install's answer. */
export function wslMoveAutoMoveState(installId: string | undefined): WslMoveAutoMoveState {
  return wslMoveAutoMoveStateOf(
    wslMoveAutoMoveEffectivePercent(),
    wslMoveAutoMovesBridgeProjectsForInstall(installId)
  )
}
