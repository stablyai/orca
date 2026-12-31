// Finds a chat's workers by title, including finished ones too old for its feed.
import { useEffect, useMemo, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  ORCHESTRATION_SESSION_WORKERS_METHOD,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'
import {
  WORKER_TITLE_QUERY_MAX,
  workerTitleMatcher
} from '#shared/orchestration/workers/worker-title-search'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const TYPING_PAUSE_MS = 200
const NONE: readonly OrchestrationSessionWorker[] = []

type HostAnswer = {
  target: RuntimeClientTarget
  chat: string
  query: string
  workers: readonly OrchestrationSessionWorker[]
  failed: boolean
}

type WorkerSearch = {
  query: string
  setQuery: (query: string) => void
  /** Every worker while the query is blank, else the matches. */
  shown: readonly OrchestrationSessionWorker[]
  /** The host has not answered for this query yet. */
  pending: boolean
  /** The host could not search, so only workers in the feed were. */
  failed: boolean
}

export function useWorkerSearch(
  chat: string | undefined,
  target: RuntimeClientTarget,
  workers: readonly OrchestrationSessionWorker[]
): WorkerSearch {
  const [typed, setTyped] = useState<{ chat: string | undefined; text: string }>({ chat, text: '' })
  const [answer, setAnswer] = useState<HostAnswer | null>(null)
  // Another chat starts with an empty search.
  const text = typed.chat === chat ? typed.text : ''
  const query = text.trim()

  useEffect(() => {
    if (!chat || !query) {
      return
    }
    let current = true
    const settle = (found: readonly OrchestrationSessionWorker[], failed: boolean): void => {
      if (current) {
        setAnswer({ target, chat, query, workers: found, failed })
      }
    }
    const timer = setTimeout(() => {
      callRuntimeRpc(
        target,
        ORCHESTRATION_SESSION_WORKERS_METHOD,
        { session: chat, query },
        { suppressFeatureInteraction: true }
      ).then(
        (result) => settle(result.workers, false),
        () => settle(NONE, true)
      )
    }, TYPING_PAUSE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [chat, target, query])

  const answered =
    answer && answer.chat === chat && answer.target === target && answer.query === query
      ? answer
      : null
  const found = answered?.workers ?? NONE
  const shown = useMemo(() => {
    const matches = workerTitleMatcher(query)
    if (!matches) {
      return workers
    }
    const inFeed = new Set(workers.map((worker) => worker.dispatchId))
    // The feed's copy is live. An older host ignores the query, so its answer is filtered too.
    return [...workers, ...found.filter((worker) => !inFeed.has(worker.dispatchId))].filter(
      (worker) => matches(worker.title)
    )
  }, [workers, found, query])

  return {
    query: text,
    setQuery: (next) => setTyped({ chat, text: next.slice(0, WORKER_TITLE_QUERY_MAX) }),
    shown,
    pending: query !== '' && !answered,
    failed: answered?.failed === true
  }
}
