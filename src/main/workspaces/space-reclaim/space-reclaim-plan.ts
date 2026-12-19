import { randomUUID } from 'node:crypto'
import type { SpaceReclaimCandidate } from '../../../shared/workspace-disk-space/space-reclaim-types'

/**
 * How the host undoes one candidate. Only plans from a recent scan of this process are applied,
 * so a client can name a candidate but never a path. `root` is the folder the target must still
 * sit under (by real path) at removal; `idleDays` the quiet time it must still show.
 */
export type SpaceReclaimRemoval =
  | { kind: 'none' }
  | { kind: 'git-worktree'; worktreePath: string; gitCwd: string }
  | { kind: 'clone'; path: string; root: string; idleDays: number }
  | { kind: 'folder'; path: string; root: string; idleDays: number }
  | { kind: 'paths'; paths: string[]; root: string; idleDays: number | null }

export type SpaceReclaimPlan = {
  candidate: SpaceReclaimCandidate
  removal: SpaceReclaimRemoval
}

/** A scan older than this is stale: apply refuses and the client scans again. */
export const SPACE_RECLAIM_PLAN_MAX_AGE_MS = 30 * 60_000

/** Recent scans by id; apply names the scan the person saw, so another caller's scan cannot swap in its plans. */
const scans = new Map<string, { at: number; plans: Map<string, SpaceReclaimPlan> }>()
const MAX_REMEMBERED_SCANS = 8

/** Keeps a scan's plans and returns the id an apply must name. */
export function rememberSpaceReclaimPlans(
  plans: readonly SpaceReclaimPlan[],
  at = Date.now()
): string {
  const scanId = randomUUID()
  scans.set(scanId, { at, plans: new Map(plans.map((plan) => [plan.candidate.id, plan])) })
  for (const oldest of scans.keys()) {
    if (scans.size <= MAX_REMEMBERED_SCANS) {
      break
    }
    scans.delete(oldest)
  }
  return scanId
}

export function takeSpaceReclaimPlan(
  scanId: string,
  candidateId: string,
  now = Date.now()
): SpaceReclaimPlan | null {
  const scan = scans.get(scanId)
  if (!scan || now - scan.at > SPACE_RECLAIM_PLAN_MAX_AGE_MS) {
    return null
  }
  const plan = scan.plans.get(candidateId) ?? null
  scan.plans.delete(candidateId)
  return plan
}
