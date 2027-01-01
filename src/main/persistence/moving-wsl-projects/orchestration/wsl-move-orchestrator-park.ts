/** Which parked distros a trigger other than the user's may move again (Stage 2). */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'

type Parked = Extract<WslMoveOrchestratorState, { kind: 'parked' }>

/**
 * What may move a parked distro again without the user: a new build, a new build while automatic
 * attempts are left, the next start (which settles it), or nothing. `answered`: the user chose
 * this park (or its prompt), so nothing of Orca's own moves it and there is nothing to tell them.
 */
type ParkedRearm = 'new-build' | 'new-build-while-attempts-left' | 'restart' | 'never' | 'answered'

function parkedRearm(reason: Parked['reason']): ParkedRearm {
  switch (reason) {
    // A new build may carry the host's update, or settle what kept an earlier move from settling.
    // Neither paused any terminal, so neither spent an attempt: one try per build.
    case 'host-update-required':
    case 'stuck':
      return 'new-build'
    // An export refusal can be passing state too (a run in flight before builds that wait on it, a
    // slept pane's history unreadable once): one try per build, while attempts are left, since
    // one from the move itself came after its pause and counted.
    // A newer build may carry more than one that found too much saved state.
    case 'export-incomplete':
    case 'manifest-too-large':
      return 'new-build-while-attempts-left'
    // Failed moves sleep the user's terminals each time, so their count is for good, not per build.
    // A path the host lists under another project only the user settles.
    case 'attempts-exhausted':
    case 'path-conflict':
      return 'never'
    // The user answered: a lapsed Not now brings the prompt back, never a move of its own.
    case 'not-now':
    case 'declined':
    case 'removal-pending':
      return 'answered'
    // A move committed on the host whose desktop half the next start finishes.
    case 'finish-pending':
      return 'restart'
  }
}

export function parkedMayStart(
  state: Parked,
  newBuild: boolean,
  /** False once the distro spent its automatic attempts: no build re-arms them, only the user. */
  attemptsLeft: boolean,
  oneMoreTryUsed: boolean
): boolean {
  // Given up by a build that could not sleep every workspace: one more try, once.
  if (state.reason === 'attempts-exhausted') {
    return !oneMoreTryUsed
  }
  switch (parkedRearm(state.reason)) {
    case 'new-build':
      return newBuild
    case 'new-build-while-attempts-left':
      return newBuild && attemptsLeft
    case 'restart':
    case 'never':
    case 'answered':
      return false
  }
}

/**
 * A park Orca's own moves stay out of for good though the user never chose it: they need to hear
 * of it. Derived from what re-arms the park, so a new forever-park cannot go untold. Too much saved
 * state is told as well: the user can trim it now, and no build is sure to carry it.
 */
export function parkedNeedsAttention(state: Parked, attemptsLeft: boolean): boolean {
  const rearm = parkedRearm(state.reason)
  return (
    rearm === 'never' ||
    state.reason === 'manifest-too-large' ||
    (rearm === 'new-build-while-attempts-left' && !attemptsLeft)
  )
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
  if (record.state.kind === 'parked' && record.state.reason === 'attempts-exhausted') {
    return next === record ? record : { ...next, appVersion, oneMoreTryUsed: true }
  }
  if (record.state.kind !== 'parked' || record.appVersion === appVersion) {
    return next
  }
  return next.appVersion === appVersion ? next : { ...next, appVersion }
}
