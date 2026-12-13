/** Which parked distros a trigger other than the user's may move again (Stage 2). */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

export function parkedMayStart(
  state: Extract<WslMoveOrchestratorState, { kind: 'parked' }>,
  newBuild: boolean,
  /** False once the distro spent its automatic attempts: no build re-arms them, only the user. */
  attemptsLeft: boolean
): boolean {
  switch (state.reason) {
    // A new build may carry the host's update, or settle what kept an earlier move from settling.
    // Neither paused any terminal, so neither spent an attempt: one try per build.
    case 'host-update-required':
    case 'stuck':
      return newBuild
    // An export refusal can be passing state too (a run in flight before builds that wait on it, a
    // slept pane's history unreadable once): one try per build, while attempts are left, since
    // one from the move itself came after its pause and counted.
    case 'export-incomplete':
      return newBuild && attemptsLeft
    // Failed moves sleep the user's terminals each time, so their count is for good, not per build.
    // A path the host lists under another project only the user can settle. And the user answered
    // the rest: a lapsed Not now brings the prompt back, never a move of its own.
    case 'attempts-exhausted':
    case 'path-conflict':
    case 'not-now':
    case 'manifest-too-large':
    case 'declined':
    case 'removal-pending':
    case 'finish-pending':
      return false
  }
}

/**
 * `next` after a park a new build may retry once: whatever the retry led to, it was this build's
 * one try, so the record names this build and later wakes leave it parked. The attempt count
 * stays: it counts every automatic attempt since the last success or user Retry.
 */
export function withNewBuildRetrySpent(
  record: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  appVersion: string
): WslMoveOrchestratorRecord {
  if (record.state.kind !== 'parked' || record.appVersion === appVersion) {
    return next
  }
  return next.appVersion === appVersion ? next : { ...next, appVersion }
}
