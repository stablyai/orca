import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  WorkerReviewPolicy,
  type WorkerReviewPolicyValue
} from '../../../../shared/orchestration/worker-accounts/worker-review-policy'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { removeStoredGrant } from './worker-account-grant-store'

type DispatchRow = { run_id: string; worktree_id: string | null; review: string | null }

/**
 * The coordinating peer changes a running worker's review here (opt-in, other reviewers, opt-out):
 * the Dispatch keeps the new policy and grants no longer in it are deleted at once.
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
      await removeStoredGrant(userDataPath, peerRun.peer_fingerprint, grant.grantId)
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
