import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiReviewRange,
  AiReviewReviewer,
  AiReviewRunStatus
} from '../../../../src/shared/ai-review/ai-review-types'
import type { DiffComment } from '../../../../src/shared/file-review/diff-comment-types'
import { DiffCommentSchema } from '../../../../src/shared/file-review/diff-comment-schema'
import { AiReviewRunStatusSchema } from '../../../../src/shared/ai-review/ai-review-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { refusedRpcMessageOrFallback } from '../../transport/rpc/rpc-refusal-message'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import { HOSTS_BEFORE, isMethodMissing } from '../../../../src/shared/older-versions/hosts-before'
import { translate } from '../../i18n/mobile-i18n'
import {
  aiReviewCancelRun,
  aiReviewFindingsRun,
  aiReviewReviewersRun,
  aiReviewStartRun
} from './mobile-ai-review-operations'

const CALL_TIMEOUT_MS = 30_000

export type MobileAiReviewState = {
  run: AiReviewRunStatus | null
  reviewers: AiReviewReviewer[] | null
  findings: DiffComment[]
  error: string | null
  starting: boolean
  load: () => void
  start: (reviewerIds: string[], range: AiReviewRange) => void
  cancel: () => void
}

function failure(error: unknown): string {
  const updateHost = translate(
    'sourceControl.aiReview.failed',
    'Review with AI is not available. Update Orca on the host this workspace runs on.'
  )
  // An older host refuses the unknown method with its own wording; it needs the update instruction.
  if (error instanceof RpcRefusedError && isMethodMissing(error, HOSTS_BEFORE.v1_4_327)) {
    return updateHost
  }
  return refusedRpcMessageOrFallback(error, updateHost)
}

// A refused subscribe reads like a refused call; any other end keeps its words or says updates stopped.
function streamEndText(frame: object): string {
  const refusal = 'error' in frame ? frame.error : undefined
  if (
    refusal &&
    typeof refusal === 'object' &&
    'code' in refusal &&
    typeof refusal.code === 'string'
  ) {
    const message =
      'message' in refusal && typeof refusal.message === 'string' ? refusal.message : ''
    return failure(
      new RpcRefusedError(refusal.code, message, 'data' in refusal ? refusal.data : undefined)
    )
  }
  return 'message' in frame && typeof frame.message === 'string' && frame.message
    ? frame.message
    : translate(
        'sourceControl.aiReview.updatesStopped',
        'Live review updates stopped. Reopen this sheet to resume them.'
      )
}

async function readFindings(client: RpcClient, worktree: string): Promise<DiffComment[]> {
  const reply = await aiReviewFindingsRun.request(
    client,
    { worktree },
    { timeoutMs: CALL_TIMEOUT_MS }
  )
  return aiReviewFindingsRun.interpret(reply).findings.flatMap((entry) => {
    const parsed = DiffCommentSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
}

/** Follows the AI review of one workspace from the phone: reviewers, live run status and findings. */
export function useMobileAiReview(
  client: RpcClient | null,
  worktreeId: string,
  active: boolean
): MobileAiReviewState {
  const worktree = `id:${worktreeId}`
  const [run, setRun] = useState<AiReviewRunStatus | null>(null)
  const [reviewers, setReviewers] = useState<AiReviewReviewer[] | null>(null)
  const [findings, setFindings] = useState<DiffComment[]>([])
  const [error, setError] = useState<string | null>(null)
  // Kept apart from start and cancel errors so a resumed stream clears only its own.
  const [streamError, setStreamError] = useState<string | null>(null)
  const [findingsError, setFindingsError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)

  // Another workspace starts from nothing rather than showing the previous one's run; a new
  // connection drops the start the old one can no longer finish.
  const [shown, setShown] = useState({ worktree, client })
  if (shown.worktree !== worktree || shown.client !== client) {
    setShown({ worktree, client })
    if (shown.worktree !== worktree) {
      setRun(null)
      setFindings([])
      setReviewers(null)
      setError(null)
      setStreamError(null)
      setFindingsError(null)
    }
    setStarting(false)
  }
  // Each workspace or connection gets a fresh identity. A reply lands only while its request's
  // identity is current, so a return to an earlier workspace still drops its old replies.
  const identity = useMemo(() => ({ worktree, client }), [client, worktree])
  const currentIdentity = useRef(identity)
  useEffect(() => {
    currentIdentity.current = identity
  }, [identity])
  const owner = useCallback(() => () => currentIdentity.current === identity, [identity])

  // Status frames each refresh the list; only the newest answer for this workspace may land.
  const findingsRequest = useRef(0)
  const refreshFindings = useCallback(() => {
    if (!client) {
      return
    }
    const request = ++findingsRequest.current
    const owns = owner()
    const current = () => request === findingsRequest.current && owns()
    // A failed refresh keeps the findings already shown and says the list may be stale.
    readFindings(client, worktree).then(
      (next) => {
        if (current()) {
          setFindings(next)
          setFindingsError(null)
        }
      },
      () => {
        if (current()) {
          setFindingsError(
            translate(
              'sourceControl.aiReview.findingsFailed',
              'Could not load the latest findings. Reopen this sheet to try again.'
            )
          )
        }
      }
    )
  }, [client, owner, worktree])

  useEffect(() => {
    if (!client || !active) {
      return
    }
    return client.subscribe('review.subscribe', { worktree }, (payload) => {
      if (!payload || typeof payload !== 'object') {
        return
      }
      // The stream ended, so nothing will report the run's outcome; stop showing it as live.
      if ('type' in payload && (payload.type === 'error' || payload.type === 'end')) {
        setRun((current) =>
          current?.state === 'running' ? { ...current, state: 'interrupted' } : current
        )
        setStreamError(streamEndText(payload))
        return
      }
      if (!('run' in payload)) {
        return
      }
      const parsed = payload.run === null ? null : AiReviewRunStatusSchema.safeParse(payload.run)
      const next = parsed === null ? null : parsed.success ? parsed.data : undefined
      if (next === undefined) {
        return
      }
      setStreamError(null)
      setRun((current) =>
        current?.state === 'running' && next === null ? { ...current, state: 'interrupted' } : next
      )
      refreshFindings()
    })
  }, [active, client, refreshFindings, worktree])

  // Reopening the sheet loads again; only the newest load's reviewers or error may land.
  const reviewersRequest = useRef(0)
  const load = useCallback(() => {
    if (!client) {
      return
    }
    setError(null)
    const request = ++reviewersRequest.current
    const owns = owner()
    const current = () => request === reviewersRequest.current && owns()
    aiReviewReviewersRun
      .request(client, { worktree }, { timeoutMs: CALL_TIMEOUT_MS })
      .then((reply) => {
        const next = aiReviewReviewersRun.interpret(reply).reviewers
        if (current()) {
          setReviewers(next)
        }
      })
      .catch((caught: unknown) => {
        if (current()) {
          setError(failure(caught))
        }
      })
    refreshFindings()
  }, [client, owner, refreshFindings, worktree])

  const start = useCallback(
    (reviewerIds: string[], range: AiReviewRange) => {
      if (!client) {
        return
      }
      setStarting(true)
      setError(null)
      const owns = owner()
      aiReviewStartRun
        .request(
          client,
          { worktree, range, reviewers: reviewerIds },
          { timeoutMs: CALL_TIMEOUT_MS }
        )
        .then((reply) => {
          const next = aiReviewStartRun.interpret(reply).run
          if (owns()) {
            // The acknowledgement is the run's first snapshot; frames already streamed are newer.
            setRun((current) => (current?.runId === next.runId ? current : next))
          }
        })
        .catch((caught: unknown) => {
          if (owns()) {
            setError(failure(caught))
          }
        })
        .finally(() => {
          if (owns()) {
            setStarting(false)
          }
        })
    },
    [client, owner, worktree]
  )

  const cancel = useCallback(() => {
    if (!client || run?.state !== 'running') {
      return
    }
    const owns = owner()
    aiReviewCancelRun
      .request(client, { worktree, runId: run.runId }, { timeoutMs: CALL_TIMEOUT_MS })
      .then((reply) => aiReviewCancelRun.interpret(reply))
      .catch((caught: unknown) => {
        if (owns()) {
          setError(failure(caught))
        }
      })
  }, [client, owner, run, worktree])

  return {
    run,
    reviewers,
    findings,
    error: error ?? streamError ?? findingsError,
    starting,
    load,
    start,
    cancel
  }
}
