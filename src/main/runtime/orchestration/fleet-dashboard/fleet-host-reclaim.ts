import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { logSpaceReclaim } from '../../rpc/methods/workspace-space/space-reclaim-methods'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import {
  isSpaceReclaimScanResult,
  readSpaceReclaimApplyResult,
  type FleetHostReclaimScan
} from '#shared/orchestration/fleet-dashboard/fleet-host-reclaim-contract'
import type { SpaceReclaimApplyResult } from '#shared/workspace-disk-space/space-reclaim-types'
import { scanSpaceReclaim } from '../../../workspaces/space-reclaim/space-reclaim-scan'
import {
  applySpaceReclaimCandidate,
  type SpaceReclaimApplied
} from '../../../workspaces/space-reclaim/space-reclaim-apply'
import { probeSpaceReclaimGit } from '../../../workspaces/space-reclaim/space-reclaim-git-probe'
import { takeSpaceReclaimPlan } from '../../../workspaces/space-reclaim/space-reclaim-plan'
import { queueWorkspaceDelete } from '../../workspaces/lifecycle/workspace-lifecycle-commands'
import { OrchestrationError } from '../orchestration-error'
import { fleetHostId } from './fleet-owner-gate'

// A first scan sizes every idle checkout with du; a large disk can take minutes.
const SCAN_TIMEOUT_MS = 10 * 60_000
const APPLY_TIMEOUT_MS = 5 * 60_000

function failed(error: unknown): SpaceReclaimApplyResult {
  return {
    ok: false,
    reason: 'failed',
    message: errorMessage(error)
  }
}

function isMethodMissing(error: unknown): boolean {
  return error instanceof OrchestrationError && error.code === 'method_not_found'
}

/** One host's reclaim list, scanned on that host when a person opens it; an unreachable host throws. */
export async function scanFleetHostReclaim(
  runtime: OrcaRuntimeService,
  params: { host: string; idleDays?: number }
): Promise<FleetHostReclaimScan> {
  const environmentId = await fleetHostId(runtime, params.host)
  if (environmentId === COORDINATOR_HOST_ID) {
    return {
      kind: 'ok',
      result: await scanSpaceReclaim(runtime.parts.host.requireStore(), {
        idleDays: params.idleDays
      })
    }
  }
  try {
    const reply = await runtime.parts.orchestration.callOrchestrationWorkerServer(
      environmentId,
      'workspaceSpace.reclaimScan',
      params.idleDays === undefined ? {} : { idleDays: params.idleDays },
      SCAN_TIMEOUT_MS
    )
    if (!isSpaceReclaimScanResult(reply)) {
      throw new Error('The host sent an unreadable answer.')
    }
    return { kind: 'ok', result: reply }
  } catch (error) {
    if (isMethodMissing(error)) {
      return { kind: 'needs-update' }
    }
    throw error
  }
}

/** The coordinator's own idle worktree: git is checked again, never forced, and the branch stays. */
async function removeLocalWorktree(
  runtime: OrcaRuntimeService,
  scanId: string,
  candidateId: string
): Promise<SpaceReclaimApplied> {
  const plan = takeSpaceReclaimPlan(scanId, candidateId)
  const worktreeId = plan?.candidate.worktreeId
  if (!plan || plan.candidate.action !== 'remove-worktree' || !worktreeId) {
    return {
      result: {
        ok: false,
        reason: 'not-found',
        message: 'Scan again: this item is no longer listed.'
      },
      candidate: null
    }
  }
  const git = await probeSpaceReclaimGit(plan.candidate.path)
  if (git.dirty !== false || git.unpushedCommits !== 0) {
    return {
      result: {
        ok: false,
        reason: 'has-work',
        message: 'This checkout has work that is not committed and pushed.'
      },
      candidate: plan.candidate
    }
  }
  const selector = `id:${worktreeId}`
  const hostId = (await runtime.parts.catalog.showManagedWorktree(selector)).hostId
  await queueWorkspaceDelete(
    runtime,
    selector,
    hostId,
    { deleteBranch: false },
    () => runtime.parts.workspaces.resolveWorktreeRemovalTarget(selector, hostId),
    (target, removal) =>
      runtime.parts.workspaces.removeManagedWorktree(`id:${target.id}`, {
        ...removal,
        resolvedTarget: target,
        waitForBackgroundRemoval: true
      })
  )
  return { result: { ok: true, freedBytes: plan.candidate.sizeBytes }, candidate: plan.candidate }
}

/** Another host's worktree goes through its own removal: git there refuses a dirty checkout. */
async function removeHostWorktree(
  runtime: OrcaRuntimeService,
  environmentId: string,
  worktreeId: string
): Promise<SpaceReclaimApplyResult> {
  await runtime.parts.orchestration.callOrchestrationWorkerServer(
    environmentId,
    'worktree.rm',
    { worktree: `id:${worktreeId}`, deleteBranch: false, waitForBackgroundRemoval: true },
    APPLY_TIMEOUT_MS
  )
  return { ok: true, freedBytes: null }
}

/** Applies one candidate of the host's last scan; the host refuses ids its scan never offered and
 *  logs its own Fleet history row, as the coordinator does for its own disk. */
export async function applyFleetHostReclaim(
  ctx: RpcContext,
  params: { host: string; scanId: string; candidateId: string; worktreeId?: string }
): Promise<SpaceReclaimApplyResult> {
  const { runtime } = ctx
  const environmentId = await fleetHostId(runtime, params.host)
  try {
    if (environmentId === COORDINATOR_HOST_ID) {
      const applied = params.worktreeId
        ? await removeLocalWorktree(runtime, params.scanId, params.candidateId)
        : await applySpaceReclaimCandidate(params.scanId, params.candidateId)
      logSpaceReclaim(ctx, applied, params.candidateId)
      return applied.result
    }
    if (params.worktreeId) {
      return await removeHostWorktree(runtime, environmentId, params.worktreeId)
    }
    const reply = await runtime.parts.orchestration.callOrchestrationWorkerServer(
      environmentId,
      'workspaceSpace.reclaimApply',
      { scanId: params.scanId, candidateId: params.candidateId },
      APPLY_TIMEOUT_MS
    )
    return readSpaceReclaimApplyResult(reply) ?? failed('The host sent an unreadable answer.')
  } catch (error) {
    return failed(error)
  }
}
