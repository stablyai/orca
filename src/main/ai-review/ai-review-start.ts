import { createHash, randomUUID } from 'node:crypto'
import type { AiReviewRange, AiReviewRunStatus } from '../../shared/ai-review/ai-review-types'
import { cancelLocalGeneration } from '../text-generation/execution/source-control-generation-lanes'
import { collectAiReviewDiff, type AiReviewDiff } from './ai-review-diff'
import { checkoutAiReviewSnapshot } from './ai-review-snapshot'
import type { AiReviewHost } from './ai-review-host'
import { readHostCustomReviewers, resolveAiReviewer } from './ai-review-reviewers'
import { executeAiReviewRun, type AiReviewRunContext } from './ai-review-runner'
import {
  cancelAiReviewRun,
  getLatestAiReviewRun,
  isAiReviewRunActive,
  isAiReviewRunCanceling,
  startAiReviewRun
} from './ai-review-run-registry'

export type AiReviewRunRequest = {
  worktree: string
  range: AiReviewRange
  reviewers: string[]
  promptTemplate?: string
  origin?: string
  /** Cancel the workspace's running review and start this one, e.g. for a newer agent turn. */
  supersede?: boolean
  /** Return the latest run unchanged when it reviewed the same diff and live files with the same reviewers, reviewer commands, prompt and origin. */
  skipIfSameDiff?: boolean
}

const ALREADY_RUNNING = 'A review is already running in this workspace.'

export type AiReviewStartResult = { run: AiReviewRunStatus; skipped?: true }

// A snapshot's tree alone does not fix its diff: a base such as HEAD can move, so the patch is hashed
// too, and the tree itself, since a moved ref can give the same patch over other files. The prompt and the reviewer commands are part of it: a run under others reviewed differently.
// A live-checkout review also keys on the files the reviewer can read there (`liveState`).
function diffHash(
  diff: AiReviewDiff,
  range: AiReviewRange,
  prompt: string | undefined,
  reviewerConfig: unknown
): string {
  return createHash('sha256')
    .update(JSON.stringify([range, diff.files, diff.untracked, prompt ?? null, reviewerConfig]))
    .update('\0')
    .update(diff.untrackedBlobs ?? '')
    .update('\0')
    .update(diff.liveState ?? '')
    .update('\0')
    .update(diff.treeOid ?? '')
    .update('\0')
    .update(diff.patch)
    .digest('hex')
}

function sameReview(
  latest: AiReviewRunStatus | undefined,
  hash: string,
  range: AiReviewRange,
  reviewerIds: readonly string[],
  origin: string | undefined
): latest is AiReviewRunStatus {
  // A run whose cancel was asked for is ending without reviewing everything.
  if (
    !latest ||
    latest.diffHash !== hash ||
    latest.state === 'interrupted' ||
    isAiReviewRunCanceling(latest.runId)
  ) {
    return false
  }
  // A caller reads findings by its origin, so another origin's run would show it none.
  if (latest.origin !== origin) {
    return false
  }
  if (JSON.stringify(latest.range) !== JSON.stringify(range)) {
    return false
  }
  // A reviewer that failed or was canceled has not reviewed this diff, so a retry runs again.
  const reviewed = new Set(
    latest.reviewers
      .filter((reviewer) => reviewer.state !== 'failed' && reviewer.state !== 'canceled')
      .map((reviewer) => reviewer.reviewerId)
  )
  // The same set: a run with more reviewers would show findings the caller did not ask for.
  const asked = new Set(reviewerIds)
  return (
    new Set(latest.reviewers.map((reviewer) => reviewer.reviewerId)).size === asked.size &&
    [...asked].every((id) => reviewed.has(id))
  )
}

// The checkout instance each workspace's latest run was started for; none before the first metadata write.
const runCheckouts = new Map<string, { runId: string; instanceId: string | undefined }>()

function sameCheckout(
  run: AiReviewRunStatus | undefined,
  worktreeId: string,
  instanceId: string | undefined
): boolean {
  const checkout = runCheckouts.get(worktreeId)
  // As the note write: a run started before the checkout had an id cannot tell, so it counts as this one.
  return (
    checkout !== undefined &&
    checkout.runId === run?.runId &&
    (checkout.instanceId === undefined || checkout.instanceId === instanceId)
  )
}

/** Collects the diff, then starts the reviewers in parallel and returns at once. */
export async function startAiReview(
  host: AiReviewHost,
  request: AiReviewRunRequest
): Promise<AiReviewStartResult> {
  const target = await host.resolveTarget(request.worktree)
  const reviewerIds = [...new Set(request.reviewers)]
  if (reviewerIds.length === 0) {
    throw new Error('Pick at least one reviewer.')
  }
  const diff = await collectAiReviewDiff(target.cwd, request.range, target.gitOptions)
  const promptTemplate = request.promptTemplate ?? target.hostSettings?.promptTemplate
  // Custom command reviewers come only from the host's own settings, never from a caller.
  const customReviewers = readHostCustomReviewers(target.hostSettings?.customReviewers)
  const hash = diffHash(diff, request.range, promptTemplate, [
    customReviewers,
    target.agentCmdOverrides ?? null
  ])
  // A request for a checkout replaced during its awaits is stale: it neither reuses nor cancels a run.
  // The check itself is synchronous, so nothing runs between it and the code that relies on it.
  const checkoutReplaced = (): boolean =>
    target.instanceId !== undefined && host.readInstanceId(target.worktreeId) !== target.instanceId
  const replacedError = (): Error =>
    new Error('The workspace was replaced while this review was starting.')
  if (checkoutReplaced()) {
    throw replacedError()
  }
  const latest = getLatestAiReviewRun(target.worktreeId)
  if (
    request.skipIfSameDiff &&
    sameCheckout(latest, target.worktreeId, target.instanceId) &&
    sameReview(latest, hash, request.range, reviewerIds, request.origin)
  ) {
    return { run: latest, skipped: true }
  }
  // Refused now when already certain, so no snapshot is checked out for nothing; rechecked after it.
  if (
    isAiReviewRunActive(target.worktreeId) &&
    !request.supersede &&
    sameCheckout(latest, target.worktreeId, target.instanceId)
  ) {
    throw new Error(ALREADY_RUNNING)
  }
  // Reviewers of a snapshot start in its own folder; only agent reviewers run under the read-only policy.
  const snapshot = diff.treeOid
    ? await checkoutAiReviewSnapshot(target.cwd, diff.treeOid, target.gitOptions)
    : null
  if (checkoutReplaced()) {
    await snapshot?.dispose()
    throw replacedError()
  }
  // No await from this check to the start below, so two callers cannot both pass it.
  const active = getLatestAiReviewRun(target.worktreeId)
  if (isAiReviewRunActive(target.worktreeId)) {
    // A run for a replaced checkout at this path can no longer save; it gives way to this one.
    const predecessor = !sameCheckout(active, target.worktreeId, target.instanceId)
    if ((!request.supersede && !predecessor) || !active) {
      await snapshot?.dispose()
      throw new Error(ALREADY_RUNNING)
    }
    cancelAiReviewRun(active.runId, target.worktreeId)
  }
  const reviewTarget = snapshot ? { ...target, cwd: snapshot.dir } : target
  const runId = randomUUID()
  let canceled = false
  const laneId = (reviewerId: string): string => `${runId}:${reviewerId}`
  const status: AiReviewRunStatus = {
    runId,
    worktreeId: target.worktreeId,
    range: request.range,
    state: 'running',
    diffHash: hash,
    ...(request.origin ? { origin: request.origin } : {}),
    startedAt: Date.now(),
    reviewers: reviewerIds.map((reviewerId) => ({
      reviewerId,
      label: resolveAiReviewer(reviewerId, request.range, {
        agentCmdOverrides: target.agentCmdOverrides,
        customReviewers
      }).label,
      state: 'queued'
    }))
  }
  runCheckouts.set(target.worktreeId, { runId, instanceId: target.instanceId })
  startAiReviewRun(status, () => {
    canceled = true
    for (const reviewerId of reviewerIds) {
      cancelLocalGeneration('code-review', reviewTarget.cwd, laneId(reviewerId))
    }
  })
  const ctx: AiReviewRunContext = {
    host,
    target: reviewTarget,
    runId,
    range: request.range,
    customReviewers,
    ...(request.origin ? { origin: request.origin } : {}),
    isCanceled: () => canceled,
    laneId
  }
  void executeAiReviewRun(ctx, reviewerIds, diff, promptTemplate).finally(() =>
    // A failed cleanup only leaves a temporary folder behind; it must not reject this detached run.
    snapshot
      ?.dispose()
      .catch((error: unknown) => console.error('[ai-review] snapshot cleanup failed', error))
  )
  return { run: status }
}
