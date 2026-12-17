import { getTrackedWebSessionTabsWorktrees } from '../tracking/tracking'
import { getWebSessionTabsTrackingGeneration } from '../tracking/tracking-lifecycle'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { VisibilityResumeOmission } from '../state'
import type {
  MirroredRuntimeEnvironment,
  VisibilityResumeBatch,
  VisibilityResumeEnvironment
} from './visibility-resume-types'

export function buildVisibilityResumeBatch(args: {
  visibilityGeneration: number
  restartingSpecIndexes: readonly number[]
  environmentIdBySubscriptionSpec: readonly string[]
  environments: readonly MirroredRuntimeEnvironment[]
  omissions: Map<string, VisibilityResumeOmission>
  activeRuntimeWorktreeKey: () => string | null
  /** False when joining a running batch, whose omissions are still in use. */
  pruneOmissions?: boolean
}): VisibilityResumeBatch | null {
  const activeKey = args.activeRuntimeWorktreeKey()
  for (const [key, omission] of args.pruneOmissions === false ? [] : args.omissions) {
    if (key !== activeKey || omission.visibilityGeneration < args.visibilityGeneration - 1) {
      args.omissions.delete(key)
    }
  }
  const resumed = new Map<string, VisibilityResumeEnvironment>()
  const trackedWorktreeIds = new Set<string>()
  for (const index of args.restartingSpecIndexes) {
    const environmentId = args.environmentIdBySubscriptionSpec[index]
    if (!environmentId) {
      continue
    }
    const trackedWorktrees = getTrackedWebSessionTabsWorktrees(environmentId)
    if (trackedWorktrees.length === 0) {
      continue
    }
    for (const { worktree } of trackedWorktrees) {
      trackedWorktreeIds.add(worktree)
    }
    const descriptor = args.environments.find((entry) => entry.environmentId === environmentId)
    resumed.set(environmentId, {
      trackedWorktrees,
      inventoryReceived: false,
      latestInventoryReceivedFrame: 0,
      pendingMissingWorktrees: new Set(),
      expectedEnvironmentConnectionGeneration:
        descriptor?.expectedEnvironmentConnectionGeneration ??
        getRuntimeEnvironmentConnectionGeneration(environmentId),
      expectedEnvironmentPairingRevision: descriptor?.expectedEnvironmentPairingRevision,
      expectedTrackingGeneration: getWebSessionTabsTrackingGeneration(environmentId)
    })
  }
  return resumed.size
    ? {
        visibilityGeneration: args.visibilityGeneration,
        environments: resumed,
        pendingInventoryCount: resumed.size,
        pendingMissingByWorktree: new Map(),
        deferredRepairWorktrees: new Set(),
        trackedWorktreeIds,
        reapplyableSnapshotsByKey: new Map()
      }
    : null
}

/** Adds a woken host's resume to a batch of the same hidden period, so an earlier host's resume still settles. */
export function joinVisibilityResumeBatch(
  batch: VisibilityResumeBatch,
  joining: VisibilityResumeBatch
): void {
  for (const [environmentId, environment] of joining.environments) {
    const prior = batch.environments.get(environmentId)
    if (!prior || prior.inventoryReceived) {
      batch.pendingInventoryCount += 1
    }
    if (prior) {
      environment.pendingMissingWorktrees = prior.pendingMissingWorktrees
    }
    batch.environments.set(environmentId, environment)
  }
  batch.trackedWorktreeIds = new Set([...batch.trackedWorktreeIds, ...joining.trackedWorktreeIds])
}

/** Hosts woken one at a time while hidden share that hidden period's generation and one batch. */
export function beginOrJoinVisibilityResumeBatch(
  current: VisibilityResumeBatch | null,
  args: Omit<Parameters<typeof buildVisibilityResumeBatch>[0], 'pruneOmissions'>
): VisibilityResumeBatch | null {
  const running = current?.visibilityGeneration === args.visibilityGeneration ? current : null
  const next = buildVisibilityResumeBatch({ ...args, pruneOmissions: running === null })
  if (running && next) {
    joinVisibilityResumeBatch(running, next)
  }
  return running ?? next
}
