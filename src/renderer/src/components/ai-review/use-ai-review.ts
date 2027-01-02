import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiReviewRange,
  AiReviewReviewer,
  AiReviewRunStatus
} from '#shared/ai-review/ai-review-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  ACTIVE_OWNER_FIELDS,
  OWNER_FIELDS
} from '@/runtime/sync-runtime-graph/catalog-owner-equality'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { translate } from '@/i18n/i18n'
import {
  aiReviewErrorMessage,
  cancelAiReviewRun,
  listAiReviewers,
  startAiReviewRun,
  subscribeAiReviewRuns
} from './ai-review-client'
import { writeAiReviewSettings } from './ai-review-settings-write'

const RESUBSCRIBE_DELAY_MS = 5_000
const TARGET_FIELDS = [...OWNER_FIELDS, ...ACTIVE_OWNER_FIELDS] as const

// One toast per finished run, however many review controls follow it in this window.
const announcedRuns = new Set<string>()

function announceFinished(run: AiReviewRunStatus): void {
  if (announcedRuns.has(run.runId)) {
    return
  }
  announcedRuns.add(run.runId)
  const total = run.reviewers.reduce((sum, reviewer) => sum + (reviewer.findingCount ?? 0), 0)
  const failed = run.reviewers.filter((reviewer) => reviewer.state === 'failed')
  const title = translate('aiReview.toast.finished', 'AI review finished. Findings: {{total}}', {
    total
  })
  if (failed.length > 0) {
    toast.warning(title, {
      description: failed
        .map((reviewer) =>
          translate('aiReview.toast.reviewerFailed', '{{reviewer}}: {{error}}', {
            reviewer: reviewer.label,
            error: reviewer.error ?? ''
          })
        )
        .join('\n')
    })
  } else {
    toast.success(title)
  }
}

/** Starts a run and saves its reviewers as the defaults; resolves to an error message, or null. */
async function startAndRememberReviewers(
  target: RuntimeClientTarget,
  worktreeId: string,
  reviewerIds: string[],
  range: AiReviewRange,
  onStarted: (started: AiReviewRunStatus) => void
): Promise<string | null> {
  try {
    const started = await startAiReviewRun(target, {
      worktreeId,
      range,
      reviewers: reviewerIds,
      promptTemplate: useAppStore.getState().settings?.aiReview?.promptTemplate
    })
    onStarted(started)
    void writeAiReviewSettings(() => ({ defaultReviewers: reviewerIds }))
    return null
  } catch (failure) {
    return aiReviewErrorMessage(failure)
  }
}

function targetKey(target: RuntimeClientTarget | null): string | null {
  return target ? (target.kind === 'local' ? 'local' : `env:${target.environmentId}`) : null
}

export type AiReviewState = {
  target: RuntimeClientTarget | null
  run: AiReviewRunStatus | null
  reviewers: AiReviewReviewer[] | null
  error: string | null
  starting: boolean
  loadReviewers: () => void
  start: (reviewerIds: string[], range: AiReviewRange) => Promise<void>
  cancel: () => void
}

export function useAiReview(worktreeId: string | null, hostId?: ExecutionHostId): AiReviewState {
  const key = useAppStoreFields(TARGET_FIELDS, (s) =>
    worktreeId
      ? targetKey(runtimeTargetForWorkspaceOwner(s, { workspaceId: worktreeId, hostId }))
      : null
  )
  // The key is stable across renders; rebuild the target from it so effects do not refire.
  const target = useMemo<RuntimeClientTarget | null>(
    () =>
      key === null
        ? null
        : key === 'local'
          ? { kind: 'local' }
          : { kind: 'environment', environmentId: key.slice('env:'.length) },
    [key]
  )
  const [run, setRun] = useState<AiReviewRunStatus | null>(null)
  const [reviewers, setReviewers] = useState<AiReviewReviewer[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Kept apart from action errors so a recovered subscription or reload can clear only its own.
  const [streamError, setStreamError] = useState<string | null>(null)
  const [reviewersError, setReviewersError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const seenRunning = useRef(new Set<string>())
  // Replies for a workspace this hook no longer shows are dropped.
  const owner = `${key ?? ''}|${worktreeId ?? ''}`
  const currentOwner = useRef(owner)
  useEffect(() => {
    currentOwner.current = owner
  }, [owner])

  useEffect(() => {
    setRun(null)
    setReviewers(null)
    setError(null)
    setStreamError(null)
    setReviewersError(null)
    setStarting(false)
    if (!target || !worktreeId) {
      return
    }
    let stop = (): void => {}
    let retry: ReturnType<typeof setTimeout> | null = null
    let disposed = false
    const follow = (): void => {
      stop = subscribeAiReviewRuns(target, worktreeId, {
        onRun: (next) => {
          setStreamError(null)
          // The host has no run where this window saw one running (e.g. it restarted): interrupted.
          setRun((current) =>
            current?.state === 'running' && next === null
              ? { ...current, state: 'interrupted' }
              : next
          )
          if (next?.state === 'running') {
            seenRunning.current.add(next.runId)
          } else if (
            next?.state === 'done' &&
            seenRunning.current.has(next.runId) &&
            // A stopped run also ends `done`; as on the host, it gets no finished notice.
            !next.reviewers.some((reviewer) => reviewer.state === 'canceled')
          ) {
            announceFinished(next)
          }
        },
        onLost: (lost) => {
          if (lost !== undefined) {
            setStreamError(aiReviewErrorMessage(lost))
          }
          // Release the lost subscription before a retry registers its replacement.
          stop()
          stop = () => {}
          if (!disposed && retry === null) {
            retry = setTimeout(() => {
              retry = null
              if (!disposed) {
                follow()
              }
            }, RESUBSCRIBE_DELAY_MS)
          }
        }
      })
    }
    follow()
    return () => {
      disposed = true
      if (retry !== null) {
        clearTimeout(retry)
      }
      stop()
    }
  }, [target, worktreeId])

  const loadReviewers = useCallback(() => {
    if (!target || !worktreeId) {
      return
    }
    const requestedBy = owner
    const current = (): boolean => currentOwner.current === requestedBy
    listAiReviewers(target, worktreeId).then(
      (next) => {
        if (current()) {
          setReviewers(next)
          setReviewersError(null)
        }
      },
      (failure: unknown) => {
        if (current()) {
          setReviewersError(aiReviewErrorMessage(failure))
        }
      }
    )
  }, [owner, target, worktreeId])

  const start = useCallback(
    async (reviewerIds: string[], range: AiReviewRange) => {
      if (!target || !worktreeId) {
        return
      }
      const requestedBy = owner
      const current = (): boolean => currentOwner.current === requestedBy
      setStarting(true)
      setError(null)
      const failure = await startAndRememberReviewers(
        target,
        worktreeId,
        reviewerIds,
        range,
        (started) => {
          seenRunning.current.add(started.runId)
          if (current()) {
            // The start reply is the run's first snapshot; progress already received is newer.
            setRun((shown) => (shown?.runId === started.runId ? shown : started))
          }
        }
      )
      if (current()) {
        if (failure !== null) {
          setError(failure)
        }
        setStarting(false)
      }
    },
    [owner, target, worktreeId]
  )

  const cancel = useCallback(() => {
    if (!target || !worktreeId || run?.state !== 'running') {
      return
    }
    const requestedBy = owner
    cancelAiReviewRun(target, worktreeId, run.runId).catch((failure: unknown) => {
      if (currentOwner.current === requestedBy) {
        setError(aiReviewErrorMessage(failure))
      }
    })
  }, [owner, run, target, worktreeId])

  return {
    target,
    run,
    reviewers,
    error: error ?? reviewersError ?? streamError,
    starting,
    loadReviewers,
    start,
    cancel
  }
}
