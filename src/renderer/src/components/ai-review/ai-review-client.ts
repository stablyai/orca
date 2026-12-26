import type {
  AiReviewRange,
  AiReviewReviewer,
  AiReviewRunStatus
} from '../../../../shared/ai-review/ai-review-types'
import { AiReviewRunStatusSchema } from '../../../../shared/ai-review/ai-review-schema'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { translate } from '@/i18n/i18n'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isRecord } from '../../../../shared/validation/record'

const CALL_TIMEOUT_MS = 30_000

/** A host that predates Review with AI refuses review.* by name; say so instead of its raw error. */
export function aiReviewErrorMessage(error: unknown): string {
  // A call throws RuntimeRpcCallError; a stream hands over its frame's plain `{ code, message }`.
  const failure = !(error instanceof Error) && isRecord(error) ? error : null
  const code = error instanceof RuntimeRpcCallError ? error.code : failure?.code
  if (code === 'method_not_found') {
    return translate(
      'aiReview.errors.hostTooOld',
      'Update Orca on the host this workspace runs on to review with AI.'
    )
  }
  return typeof failure?.message === 'string' ? failure.message : errorMessage(error)
}

export async function listAiReviewers(
  target: RuntimeClientTarget,
  worktreeId: string
): Promise<AiReviewReviewer[]> {
  const result = await callRuntimeRpc<{ reviewers: AiReviewReviewer[] }>(
    target,
    'review.reviewers',
    { worktree: toRuntimeWorktreeSelector(worktreeId) },
    { timeoutMs: CALL_TIMEOUT_MS }
  )
  return result.reviewers
}

export async function startAiReviewRun(
  target: RuntimeClientTarget,
  input: {
    worktreeId: string
    range: AiReviewRange
    reviewers: string[]
    promptTemplate?: string
  }
): Promise<AiReviewRunStatus> {
  const result = await callRuntimeRpc<{ run: AiReviewRunStatus; skipped?: true }>(
    target,
    'review.run',
    {
      worktree: toRuntimeWorktreeSelector(input.worktreeId),
      range: input.range,
      reviewers: input.reviewers,
      ...(input.promptTemplate?.trim() ? { promptTemplate: input.promptTemplate } : {})
    },
    { timeoutMs: CALL_TIMEOUT_MS }
  )
  return result.run
}

export async function cancelAiReviewRun(
  target: RuntimeClientTarget,
  worktreeId: string,
  runId: string
): Promise<void> {
  await callRuntimeRpc(
    target,
    'review.cancel',
    { worktree: toRuntimeWorktreeSelector(worktreeId), runId },
    { timeoutMs: CALL_TIMEOUT_MS }
  )
}

function readRun(result: unknown): AiReviewRunStatus | null | undefined {
  if (typeof result !== 'object' || result === null || !('run' in result)) {
    return undefined
  }
  if (result.run === null) {
    return null
  }
  const parsed = AiReviewRunStatusSchema.safeParse(result.run)
  return parsed.success ? parsed.data : undefined
}

/** Follows one worktree's review runs; the first frame is the latest run, if any. */
export function subscribeAiReviewRuns(
  target: RuntimeClientTarget,
  worktreeId: string,
  handlers: { onRun: (run: AiReviewRunStatus | null) => void; onLost: (error?: unknown) => void }
): () => void {
  let unsubscribe: (() => void) | null = null
  let closed = false
  void subscribeRuntimeRpc(
    target,
    'review.subscribe',
    { worktree: toRuntimeWorktreeSelector(worktreeId) },
    {
      // Frames that arrive after cleanup belong to a caller that has moved on.
      onEvent: (result) => {
        const run = readRun(result)
        if (run !== undefined && !closed) {
          handlers.onRun(run)
        }
      },
      onError: (error) => {
        if (!closed) {
          handlers.onLost(error)
        }
      },
      onClose: () => {
        if (!closed) {
          handlers.onLost()
        }
      }
    }
  )
    .then((subscription) => {
      if (closed) {
        subscription.unsubscribe()
      } else {
        unsubscribe = subscription.unsubscribe
      }
    })
    .catch((error: unknown) => {
      if (!closed) {
        handlers.onLost(error)
      }
    })
  return () => {
    closed = true
    // The transport may already have dropped a failed subscription; stopping it twice is harmless.
    try {
      unsubscribe?.()
    } catch {
      // already closed
    }
  }
}
