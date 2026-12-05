// A worker a paired server runs as its own, read on that server when this Orca's record can't tell:
// its newest follow-up there, its state and finish time, its workspace and that workspace's PR.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { splitWorktreeId } from '../../shared/worktree/id'
import { getRemoteDispatch } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import {
  getOpenRemoteRunLink,
  type RemoteRunLinkRow
} from '../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  callRemoteOwnedServer,
  type RemoteOwnedRuntime
} from '../runtime/orchestration/federation/remote-owned/remote-owned-calls'
import type { OrchestrationSessionWorkerState } from '../../shared/orchestration-session-workers'
import type { BotWorkWorker, BotWorkWorkspace } from './bot-work-types'

export type OwnerServerRuntime = RemoteOwnedRuntime

// Short: a sleeping server only leaves the row as this Orca recorded it.
const OWNER_READ_TIMEOUT_MS = 5_000
// A follow-up chain longer than this is read from where it stops; the next list goes on from there.
const MAX_FOLLOW_UPS = 8

const ServerWorkerShow = lazyZodSchema(() =>
  z.object({
    worker: z
      .object({
        state: z.string(),
        updatedAt: z.string().nullish(),
        worktreeId: z.string().nullish()
      })
      .nullish(),
    handedOnTo: z.string().nullish()
  })
)

const ServerWorktree = lazyZodSchema(() =>
  z.object({
    worktree: z.object({
      displayName: z.string().nullish(),
      branch: z.string().nullish(),
      head: z.string(),
      linkedPR: z.number().int().positive().nullish()
    })
  })
)

const ServerReview = lazyZodSchema(() =>
  z
    .object({
      number: z.number().int().positive(),
      url: z.string(),
      state: z.enum(['open', 'closed', 'merged', 'draft']),
      status: z.enum(['pending', 'success', 'failure', 'neutral']),
      reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullish(),
      headSha: z.string().nullish()
    })
    .nullable()
)

const SERVER_SETTLED: Record<string, OrchestrationSessionWorkerState> = {
  succeeded: 'completed',
  failed: 'failed',
  stopped: 'stopped',
  abandoned: 'stopped'
}

/** The open link of the Run a server-owned Dispatch belongs to; a follow-up this Orca never
 *  recorded is found by the workspace it shares with the work it continues. */
function linkOf(
  runtime: Pick<OwnerServerRuntime, 'getOrchestrationDb'>,
  worker: Pick<BotWorkWorker, 'dispatchId' | 'host' | 'worktreeId'>
): RemoteRunLinkRow | undefined {
  const db = runtime.getOrchestrationDb()
  const record =
    getRemoteDispatch(db, worker.dispatchId) ??
    (worker.worktreeId
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
        (db.db
          .prepare(
            `SELECT conversation_id FROM remote_dispatches
             WHERE environment_id = ? AND worktree_id = ? ORDER BY rowid DESC LIMIT 1`
          )
          .get(worker.host, worker.worktreeId) as { conversation_id: string } | undefined)
      : undefined)
  return record ? getOpenRemoteRunLink(db, record.conversation_id) : undefined
}

async function showOnServer(
  runtime: OwnerServerRuntime,
  link: RemoteRunLinkRow,
  dispatchId: string
) {
  return ServerWorkerShow.parse(
    await callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.workerShow',
      params: { dispatch: dispatchId },
      timeoutMs: OWNER_READ_TIMEOUT_MS,
      whileLink: ['open']
    })
  )
}

/**
 * A worker this Orca's record still shows running, as its server tells it now: the newest
 * follow-up it handed on to, whether that one settled and when, and its workspace. Undefined when
 * the server can't be read or the Run no longer reports here; the record then stands.
 */
export async function readWorkerOnOwningServer(
  runtime: OwnerServerRuntime,
  worker: BotWorkWorker
): Promise<BotWorkWorker | undefined> {
  const link = linkOf(runtime, worker)
  if (!link) {
    return undefined
  }
  try {
    let dispatchId = worker.dispatchId
    let show = await showOnServer(runtime, link, dispatchId)
    for (
      let hop = 0;
      hop < MAX_FOLLOW_UPS && show.handedOnTo && show.handedOnTo !== dispatchId;
      hop++
    ) {
      dispatchId = show.handedOnTo
      show = await showOnServer(runtime, link, dispatchId)
    }
    const settled = show.worker ? SERVER_SETTLED[show.worker.state] : undefined
    const settledAt =
      settled && show.worker?.updatedAt ? Date.parse(show.worker.updatedAt) : Number.NaN
    return {
      ...worker,
      dispatchId,
      state: settled ?? worker.state,
      stopped: settled === 'stopped' || worker.stopped,
      worktreeId: show.worker?.worktreeId ?? worker.worktreeId,
      settledAt: settled ? (Number.isFinite(settledAt) ? settledAt : worker.settledAt) : null,
      ...(settled ? { progressNote: undefined, progressUpdatedAt: undefined } : {})
    }
  } catch {
    return undefined
  }
}

/** The worker's workspace on its server and the PR that server shows for it; null when unread. */
export async function readWorkspaceOnOwningServer(
  runtime: OwnerServerRuntime,
  worker: BotWorkWorker
): Promise<BotWorkWorkspace | null> {
  const worktreeId = worker.worktreeId
  const link = worktreeId ? linkOf(runtime, worker) : undefined
  if (!worktreeId || !link) {
    return null
  }
  const call = async (method: string, params: unknown): Promise<unknown> =>
    await callRemoteOwnedServer(runtime, link, {
      method,
      params,
      timeoutMs: OWNER_READ_TIMEOUT_MS,
      whileLink: ['open']
    })
  try {
    const { worktree } = ServerWorktree.parse(
      await call('worktree.show', { worktree: `id:${worktreeId}` })
    )
    const repoId = splitWorktreeId(worktreeId)?.repoId
    const review =
      repoId && worktree.branch
        ? ServerReview.safeParse(
            await call('hostedReview.forBranch', {
              repo: `id:${repoId}`,
              branch: worktree.branch,
              currentHeadOid: worktree.head,
              linkedGitHubPR: worktree.linkedPR ?? null
            }).catch(() => null)
          )
        : undefined
    const pr = review?.success ? review.data : null
    return {
      name: worktree.displayName || worktree.branch || worktreeId,
      branch: worktree.branch || null,
      head: worktree.head,
      pullRequest: pr
        ? {
            number: pr.number,
            url: pr.url,
            state: pr.state,
            checks: pr.status,
            review: pr.reviewDecision ?? null,
            headSha: pr.headSha ?? null
          }
        : null
    }
  } catch {
    return null
  }
}
