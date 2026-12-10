/** Which parked distros a trigger other than the user's may move again (Stage 2). */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

export function parkedMayStart(
  state: Extract<WslMoveOrchestratorState, { kind: 'parked' }>,
  newBuild: boolean
): boolean {
  switch (state.reason) {
    // A new build may carry the fix for whatever kept failing, or the host's update. An export
    // refusal can be passing state too (a run in flight before builds that wait on it, a slept
    // pane's history unreadable once): park it, but try once more on the next build.
    case 'attempts-exhausted':
    case 'host-update-required':
    case 'stuck':
    case 'export-incomplete':
      return newBuild
    // The user answered: a lapsed Not now brings the prompt back, never a move of its own.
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
 * one try, so the record names this build (with its fresh count) and later wakes leave it parked.
 */
export function withNewBuildRetrySpent(
  record: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  appVersion: string
): WslMoveOrchestratorRecord {
  if (record.state.kind !== 'parked' || record.appVersion === appVersion) {
    return next
  }
  return next.appVersion === appVersion ? next : { ...next, appVersion, attempts: 0 }
}
