import { visibleRuntimeProjectIds } from './runtime-project-viewport'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export type RuntimeProjectRefreshSchedulerDeps = {
  refresh: (environmentId: string) => Promise<void>
  debounceMs?: number
  minIntervalMs?: number
  now?: () => number
  onError?: (error: unknown) => void
}

export type RuntimeProjectRefreshScheduler = {
  request: (environmentId: string) => void
  stop: () => void
}

type RefreshEntry = {
  inFlight: boolean
  lastStartedAt: number
  pending: boolean
  timer: ReturnType<typeof setTimeout> | null
}

const DEFAULT_DEBOUNCE_MS = 250
const DEFAULT_MIN_INTERVAL_MS = 5_000
const DEFAULT_REFRESH_CONCURRENCY = 5
/** Connect is one-shot and the user is waiting, so it cannot storm the way the coalesced event lane can. */
export const INTERACTIVE_CONNECT_REFRESH_CONCURRENCY = 15

export async function withRuntimeSidebarRepos<T extends { id: string }>(
  environmentId: string,
  fetchRepos: (id: string, onDeferredIcons: (restore: () => Promise<void>) => void) => Promise<T[]>,
  discover: (repos: T[]) => Promise<void>
): Promise<void> {
  let restoreIcons: (() => Promise<void>) | undefined
  const repos = await fetchRepos(environmentId, (restore) => {
    restoreIcons = restore
  })
  try {
    await discover(repos)
  } finally {
    await restoreIcons?.()
  }
}

export async function refreshRuntimeProjectWorktrees(
  environmentId: string,
  repos: readonly { id: string }[],
  fetchWorktrees: (
    repoId: string,
    options: {
      executionHostId: ExecutionHostId
      suppressRemoteLineageRefresh: true
    }
  ) => Promise<unknown>,
  concurrency = DEFAULT_REFRESH_CONCURRENCY
): Promise<void> {
  let nextIndex = 0
  const failures: { repoId: string; error: unknown }[] = []
  const repoIds = [...new Set(repos.map((repo) => repo.id))]
  const workerCount = Math.min(concurrency, repoIds.length)
  const executionHostId = toRuntimeExecutionHostId(environmentId)

  async function fetchRepo(repoId: string): Promise<void> {
    try {
      await fetchWorktrees(repoId, { executionHostId, suppressRemoteLineageRefresh: true })
    } catch (error) {
      failures.push({ repoId, error })
    }
  }

  // A large off-screen reply on the shared socket can hold up every visible row behind it.
  // Re-read the viewport as each project's workspaces displace the headers below it.
  const pending = new Set(repoIds)
  const foregroundConcurrency = Math.min(5, workerCount)
  while (pending.size > 0 && foregroundConcurrency > 0) {
    const visible = visibleRuntimeProjectIds(executionHostId)
    const next = Array.from(visible ?? [])
      .filter((id) => pending.has(id))
      .slice(0, foregroundConcurrency)
    // Catalog publication can precede React's first layout. Start with the leading projects.
    if (next.length === 0 && pending.size === repoIds.length) {
      next.push(...repoIds.slice(0, foregroundConcurrency))
    }
    if (next.length === 0) {
      break
    }
    for (const id of next) {
      pending.delete(id)
    }
    await Promise.all(next.map(fetchRepo))
  }
  const remaining = Array.from(pending)
  await Promise.all(
    Array.from({ length: Math.min(workerCount, remaining.length) }, async () => {
      while (nextIndex < remaining.length) {
        const repoId = remaining[nextIndex++]
        await fetchRepo(repoId)
      }
    })
  )
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `Failed to refresh ${failures.length} runtime project worktree(s): ${failures
        .map((failure) => failure.repoId)
        .join(', ')}`
    )
  }
}

/** Interactive connect: probes the catalog, then applies one host-wide lineage snapshot. */
export async function refreshRuntimeProjectWorktreesAndLineage(
  environmentId: string,
  repos: readonly { id: string }[],
  fetchWorktrees: Parameters<typeof refreshRuntimeProjectWorktrees>[2],
  fetchWorktreeLineage: (options: { executionHostId: ExecutionHostId }) => Promise<unknown>,
  concurrency = INTERACTIVE_CONNECT_REFRESH_CONCURRENCY
): Promise<void> {
  const executionHostId = toRuntimeExecutionHostId(environmentId)
  let worktreeFailure: { error: unknown } | null = null
  try {
    await refreshRuntimeProjectWorktrees(environmentId, repos, fetchWorktrees, concurrency)
  } catch (error) {
    worktreeFailure = { error }
  }
  // Why: a failed repo refresh must not strand the host-wide lineage snapshot.
  try {
    await fetchWorktreeLineage({ executionHostId })
  } catch (lineageError) {
    if (!worktreeFailure) {
      throw lineageError
    }
    throw new AggregateError(
      [worktreeFailure.error, lineageError],
      'Failed to refresh runtime project worktrees and lineage'
    )
  }
  if (worktreeFailure) {
    throw worktreeFailure.error
  }
}

export function createRuntimeProjectRefreshScheduler(
  deps: RuntimeProjectRefreshSchedulerDeps
): RuntimeProjectRefreshScheduler {
  const debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const minIntervalMs = deps.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
  const now = deps.now ?? Date.now
  const entries = new Map<string, RefreshEntry>()
  let stopped = false

  const getEntry = (environmentId: string): RefreshEntry => {
    let entry = entries.get(environmentId)
    if (!entry) {
      entry = {
        inFlight: false,
        lastStartedAt: 0,
        pending: false,
        timer: null
      }
      entries.set(environmentId, entry)
    }
    return entry
  }

  const schedule = (environmentId: string, entry: RefreshEntry): void => {
    if (stopped || entry.inFlight || entry.timer) {
      return
    }
    const elapsed = entry.lastStartedAt > 0 ? now() - entry.lastStartedAt : minIntervalMs
    const throttleDelay = Math.max(0, minIntervalMs - elapsed)
    const delay = Math.max(debounceMs, throttleDelay)
    entry.timer = setTimeout(() => {
      entry.timer = null
      void run(environmentId, entry)
    }, delay)
  }

  const run = async (environmentId: string, entry: RefreshEntry): Promise<void> => {
    if (stopped || !entry.pending) {
      return
    }
    entry.pending = false
    entry.inFlight = true
    entry.lastStartedAt = now()
    try {
      await deps.refresh(environmentId)
    } catch (error) {
      deps.onError?.(error)
    } finally {
      entry.inFlight = false
      if (entry.pending) {
        // Keep discovery current while bounding noisy connected-runtime repo events off the renderer path.
        schedule(environmentId, entry)
      }
    }
  }

  const request = (environmentId: string): void => {
    const trimmedEnvironmentId = environmentId.trim()
    if (!trimmedEnvironmentId || stopped) {
      return
    }
    const entry = getEntry(trimmedEnvironmentId)
    entry.pending = true
    schedule(trimmedEnvironmentId, entry)
  }

  const stop = (): void => {
    stopped = true
    for (const entry of entries.values()) {
      if (entry.timer) {
        clearTimeout(entry.timer)
      }
    }
    entries.clear()
  }

  return { request, stop }
}
