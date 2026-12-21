import type {
  WorkspaceSleepOutcome,
  WorkspaceSleepTarget
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'

/** The VM each target is bound to now, or the one its retry consented to; null when none. */
export function boundSleepVmIds(
  platform: WorkspaceSleepPlatform | null,
  targets: readonly WorkspaceSleepTarget[],
  hostGone: boolean
): Map<string, string | null> {
  return new Map(
    targets.map(({ worktreeId, terminalHost, expectedVmId }) => [
      worktreeId,
      expectedVmId !== undefined && hostGone
        ? expectedVmId
        : (platform?.vmId(
            worktreeId,
            terminalHost.kind === 'environment' ? terminalHost.environmentId : undefined
          ) ?? null)
    ])
  )
}

/** Consent attaches to the VM bound at the failure, so unverifiable outcomes carry it. */
export function withBoundVmIds(
  outcomes: readonly WorkspaceSleepOutcome[],
  boundVmIds: ReadonlyMap<string, string | null>
): WorkspaceSleepOutcome[] {
  return outcomes.map((outcome) =>
    outcome.unverifiable && outcome.failure !== undefined
      ? { ...outcome, expectedVmId: boundVmIds.get(outcome.worktreeId) ?? null }
      : outcome
  )
}
