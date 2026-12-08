import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { WorkerAccountAgent } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import {
  WorkerReviewPolicy,
  type WorkerReviewPolicyValue
} from '../../../../shared/orchestration/worker-accounts/worker-review-policy'
import type { OrchestrationDb } from '../db/orchestration-db'
import { rm } from 'node:fs/promises'
import { OrchestrationError } from '../orchestration-error'
import { grantFile, workerAccountGrantLaunchEnv } from './worker-account-grant-store'

type ReviewRow = { review: string | null; peer: string | null }

export type DispatchReviewPolicy = WorkerReviewPolicyValue & {
  /** The env a review run as `agent` starts with: its review grant's gateway token, never the
   *  worker's. Refused when the coordinator gave no grant for that agent or it is gone. */
  launchEnv: (agent: WorkerAccountAgent) => Promise<Record<string, string>>
}

/**
 * The review policy the coordinator handed with this Dispatch's start (§7.8), for the host's review
 * runs at the turn fence; null when its workspace is not opted in or the start was not a peer's.
 */
export function dispatchReviewPolicy(
  db: OrchestrationDb,
  dispatchId: string,
  userDataPath: string = getAppEnvironment().getPath('userData')
): DispatchReviewPolicy | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  const row = db.db
    .prepare(
      `SELECT CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options, '$.review') END AS review,
              p.peer_fingerprint AS peer
       FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
       LEFT JOIN peer_runs p ON p.run_id = d.run_id
       WHERE w.dispatch_id = ?`
    )
    .get(dispatchId) as ReviewRow | undefined
  const peer = row?.peer
  if (!row?.review || !peer) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(row.review)
  } catch {
    return null
  }
  const policy = WorkerReviewPolicy.safeParse(parsed)
  if (!policy.success) {
    return null
  }
  return {
    ...policy.data,
    launchEnv: async (agent) => {
      const grant = policy.data.grants.find((candidate) => candidate.agent === agent)
      if (!grant) {
        throw new Error(`The coordinator gave this workspace no ${agent} review grant.`)
      }
      return workerAccountGrantLaunchEnv(userDataPath, grant, peer)
    }
  }
}

/** Turns automatic review for a worktree on with these reviewers, or off with null (AI review's
 *  per-workspace setting, the one opt-in source its trigger reads). Installed by AI review. */
type AutoReviewSetter = (worktreeId: string, reviewers: readonly string[] | null) => Promise<void>

let setAutoReview: AutoReviewSetter | null = null

export function installWorkerAutoReview(setter: AutoReviewSetter | null): void {
  setAutoReview = setter
}

function switchAutoReview(worktreeId: string, reviewers: readonly string[] | null): void {
  if (!setAutoReview) {
    return
  }
  void setAutoReview(worktreeId, reviewers).catch(() => {
    console.warn('[orchestration] automatic review could not be changed for a worker')
  })
}

/** Once a coordinator's worker has its worktree here, its review policy switches its reviews on. */
export function applyWorkerAutoReview(
  worktreeId: string,
  review: WorkerReviewPolicyValue | undefined
): void {
  if (review) {
    switchAutoReview(worktreeId, review.reviewers)
  }
}

/** A running worker's review policy changed here: a review in progress under the old one stops. */
export type WorkerReviewPolicyChange = {
  dispatchId: string
  worktreeId: string | null
  review: WorkerReviewPolicyValue | null
}

const changeListeners = new Set<(change: WorkerReviewPolicyChange) => void>()

export function onWorkerReviewPolicyChange(
  listener: (change: WorkerReviewPolicyChange) => void
): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

type DispatchRow = { run_id: string; worktree_id: string | null; review: string | null }

/**
 * The coordinating peer changes a running worker's review here (opt-in, other reviewers, opt-out):
 * the Dispatch keeps the new policy, grants no longer in it are deleted at once, automatic review
 * follows, and listeners (the review trigger) cancel a review running under the old policy.
 */
export async function setWorkerReviewPolicyHere(
  db: OrchestrationDb,
  params: { dispatchId: string; review: WorkerReviewPolicyValue | null },
  peerRun: { run_id: string; peer_fingerprint: string },
  userDataPath: string = getAppEnvironment().getPath('userData')
): Promise<{ state: 'set' | 'cleared' }> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these three columns.
  const row = db.db
    .prepare(
      `SELECT d.run_id, w.worktree_id,
              CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options, '$.review') END AS review
       FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id = d.id
       WHERE d.id = ?`
    )
    .get(params.dispatchId) as DispatchRow | undefined
  if (row?.run_id !== peerRun.run_id) {
    throw new OrchestrationError(
      'invalid_argument',
      `No worker ${params.dispatchId} of this Run here. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const before = row.review ? WorkerReviewPolicy.safeParse(parseJson(row.review)) : null
  db.db
    .prepare(
      `UPDATE worker_dispatches SET start_options = json_set(start_options, '$.review', json(?))
       WHERE dispatch_id = ? AND json_valid(start_options)`
    )
    .run(JSON.stringify(params.review), params.dispatchId)
  const kept = new Set(params.review?.grants.map((grant) => grant.grantId) ?? [])
  for (const grant of before?.success ? before.data.grants : []) {
    if (!kept.has(grant.grantId)) {
      await rm(grantFile(userDataPath, peerRun.peer_fingerprint, grant.grantId), { force: true })
    }
  }
  if (row.worktree_id) {
    switchAutoReview(row.worktree_id, params.review?.reviewers ?? null)
  }
  const change = {
    dispatchId: params.dispatchId,
    worktreeId: row.worktree_id,
    review: params.review
  }
  for (const listener of changeListeners) {
    try {
      listener(change)
    } catch {
      console.warn('[orchestration] a review policy listener failed')
    }
  }
  return { state: params.review ? 'set' : 'cleared' }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
