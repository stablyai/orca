import type {
  AiReviewReviewerStatus,
  AiReviewRunStatus
} from '../../shared/ai-review/ai-review-types'

type Listener = (status: AiReviewRunStatus) => void

// Runs live in memory only: after a host restart a client's run id is unknown and reads as interrupted.
const latestByWorktree = new Map<string, AiReviewRunStatus>()
const cancelByRun = new Map<string, () => void>()
const listeners = new Set<{ worktreeId: string | null; listener: Listener }>()

function publish(status: AiReviewRunStatus): void {
  latestByWorktree.set(status.worktreeId, status)
  for (const entry of listeners) {
    if (entry.worktreeId === null || entry.worktreeId === status.worktreeId) {
      try {
        entry.listener(status)
      } catch (error) {
        console.error('[ai-review] status listener failed', error)
      }
    }
  }
}

export function getLatestAiReviewRun(worktreeId: string): AiReviewRunStatus | undefined {
  return latestByWorktree.get(worktreeId)
}

export function isAiReviewRunActive(worktreeId: string): boolean {
  return latestByWorktree.get(worktreeId)?.state === 'running'
}

export function startAiReviewRun(status: AiReviewRunStatus, cancel: () => void): void {
  cancelByRun.set(status.runId, cancel)
  publish(status)
}

export function updateAiReviewer(
  worktreeId: string,
  runId: string,
  reviewerId: string,
  patch: Partial<AiReviewReviewerStatus>
): void {
  const current = latestByWorktree.get(worktreeId)
  if (!current || current.runId !== runId) {
    return
  }
  publish({
    ...current,
    reviewers: current.reviewers.map((reviewer) =>
      reviewer.reviewerId === reviewerId ? { ...reviewer, ...patch } : reviewer
    )
  })
}

export function finishAiReviewRun(worktreeId: string, runId: string): AiReviewRunStatus | null {
  cancelByRun.delete(runId)
  const current = latestByWorktree.get(worktreeId)
  if (!current || current.runId !== runId) {
    return null
  }
  const finished: AiReviewRunStatus = { ...current, state: 'done', finishedAt: Date.now() }
  publish(finished)
  return finished
}

export function cancelAiReviewRun(runId: string): boolean {
  const cancel = cancelByRun.get(runId)
  cancel?.()
  return cancel !== undefined
}

export function subscribeAiReviewRuns(worktreeId: string | null, listener: Listener): () => void {
  const entry = { worktreeId, listener }
  listeners.add(entry)
  return () => {
    listeners.delete(entry)
  }
}
