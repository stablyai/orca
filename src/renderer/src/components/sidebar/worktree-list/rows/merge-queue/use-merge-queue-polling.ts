import { useEffect } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useMergeQueueStore } from '@/store/merge-queue/merge-queue-store'
import type { Repo } from '../../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../../shared/repository/repo-kind'
import {
  MERGE_QUEUE_POLL_MS,
  type HostedMergeQueueReadResult
} from '../../../../../../../shared/source-control/merge-queue/hosted-merge-queue-types'

type MergeQueueRepo = Pick<Repo, 'id' | 'path' | 'kind' | 'executionHostId'>

const READ_STATUSES = new Set(['ok', 'no-queue', 'unsupported', 'error'])

// Why: a client without the handler (web fallback) answers with a default, not a result.
function isReadResult(value: unknown): value is HostedMergeQueueReadResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    typeof value.status === 'string' &&
    READ_STATUSES.has(value.status)
  )
}

export function canReadMergeQueue(repo: MergeQueueRepo): boolean {
  return (
    Boolean(window.api?.mergeQueue) &&
    !isFolderRepo(repo) &&
    !repo.executionHostId?.startsWith('runtime:')
  )
}

/** The queue belongs to the GitHub repo, so a project spanning hosts reads through any registration Orca can read. */
export function pickMergeQueueRepo(
  repo: Repo,
  hostRepos?: ReadonlyMap<ExecutionHostId, Repo>
): Repo {
  if (canReadMergeQueue(repo)) {
    return repo
  }
  for (const candidate of hostRepos?.values() ?? []) {
    if (canReadMergeQueue(candidate)) {
      return candidate
    }
  }
  return repo
}

export async function refreshMergeQueue(repo: MergeQueueRepo): Promise<void> {
  const api = window.api?.mergeQueue
  if (!api || !canReadMergeQueue(repo)) {
    return
  }
  const result: unknown = await api.read({ repoPath: repo.path, repoId: repo.id }).catch(() => null)
  if (isReadResult(result)) {
    useMergeQueueStore.getState().setResult(repo.id, result)
  }
}

type Cadence = keyof typeof MERGE_QUEUE_POLL_MS | 'off'

function cadenceFor(result: HostedMergeQueueReadResult | undefined, open: boolean): Cadence {
  // A repo without a queue is read once per mount, not polled (spec anti-goal).
  if (result?.status === 'unsupported' || result?.status === 'no-queue') {
    return 'off'
  }
  if (result?.status !== 'ok') {
    return 'noQueue'
  }
  const { entries, departures } = result.snapshot
  return open || departures.length > 0 || entries.some((entry) => entry.mine) ? 'active' : 'idle'
}

/** Reads this repo's queue on mount, then at a cadence set by what the last read found. */
export function useMergeQueuePolling(repo: Repo): void {
  const { id, path, kind, executionHostId } = repo
  const cadence = useMergeQueueStore((state) =>
    cadenceFor(state.byRepo[id], state.openRepoId === id)
  )

  useEffect(() => {
    void refreshMergeQueue({ id, path, kind, executionHostId })
  }, [id, path, kind, executionHostId])

  useEffect(() => {
    if (cadence === 'off' || !canReadMergeQueue({ id, path, kind, executionHostId })) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => void refreshMergeQueue({ id, path, kind, executionHostId }),
      intervalMs: MERGE_QUEUE_POLL_MS[cadence],
      slowWhileUnfocused: true
    })
  }, [cadence, id, path, kind, executionHostId])
}
