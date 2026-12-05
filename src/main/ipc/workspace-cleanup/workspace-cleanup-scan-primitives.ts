import { basename } from 'node:path'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceCleanupScanError } from '../../../shared/workspace-cleanup/workspace-cleanup'

export const WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS = 8_000

export class WorkspaceCleanupScanCancelledError extends Error {
  constructor() {
    super('Workspace cleanup scan cancelled')
    this.name = 'WorkspaceCleanupScanCancelledError'
  }
}

export function throwIfWorkspaceCleanupScanAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new WorkspaceCleanupScanCancelledError()
  }
}

export function appendWorkspaceCleanupItems<T>(target: T[], entries: readonly T[]): void {
  // Large fleet batches can exceed JavaScript's spread argument limit.
  for (const entry of entries) {
    target.push(entry)
  }
}

export async function mapWorkspaceCleanupWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  let nextIndex = 0
  const workerCount = Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await fn(items[index])
      }
    })
  )
  return results
}

export async function withWorkspaceCleanupTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  message: string,
  parentSignal?: AbortSignal
): Promise<T> {
  const controller = new AbortController()
  let timeoutId: NodeJS.Timeout | undefined
  let onParentAbort: (() => void) | undefined
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort()
      reject(new Error(message))
    }, timeoutMs)
    onParentAbort = () => {
      controller.abort()
      reject(new WorkspaceCleanupScanCancelledError())
    }
    parentSignal?.addEventListener('abort', onParentAbort, { once: true })
    if (parentSignal?.aborted) {
      onParentAbort()
    }
  })
  try {
    return await Promise.race([run(controller.signal), timeoutPromise])
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
    if (onParentAbort) {
      parentSignal?.removeEventListener('abort', onParentAbort)
    }
  }
}

/** Filesystem reads cannot be cancelled, so after a timeout stop queueing more only while one is still
 *  pending: a hung mount stays latched, a slow but live one (a loaded machine) resumes. */
export type WorkspaceCleanupStallLatch = {
  isStalled: () => boolean
  holdUntilSettled: (pendingRead: Promise<unknown>) => void
}

export function createWorkspaceCleanupStallLatch(): WorkspaceCleanupStallLatch {
  let pendingReads = 0
  const release = (): void => {
    pendingReads -= 1
  }
  return {
    isStalled: () => pendingReads > 0,
    holdUntilSettled: (pendingRead) => {
      pendingReads += 1
      void pendingRead.then(release, release)
    }
  }
}

export function toWorkspaceCleanupErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createWorkspaceCleanupScanError(
  repo: Repo,
  message: string
): WorkspaceCleanupScanError {
  return {
    repoId: repo.id,
    repoName: repo.displayName || basename(repo.path),
    message,
    executionHostId: getRepoExecutionHostId(repo)
  }
}

// Git errors can expose paths/output; map causes without leaking local or remote filesystem details.
export function toSafeWorkspaceCleanupRepoScanError(error: unknown): string {
  const message = toWorkspaceCleanupErrorMessage(error)
  if (message === 'Timed out listing SSH worktrees.') {
    return 'Timed out listing remote worktrees.'
  }
  if (message === 'Timed out listing worktrees.') {
    return 'Timed out listing worktrees.'
  }
  if (message.startsWith('Timed out ')) {
    return message.replace(/\.$/, '')
  }

  const lower = message.toLowerCase()
  if (lower.includes('not a git repository') || lower.includes('not a git worktree')) {
    return 'Repository is not a git checkout.'
  }
  if (
    lower.includes('enoent') ||
    lower.includes('no such file') ||
    lower.includes('cannot find') ||
    lower.includes('does not exist')
  ) {
    return 'Repository folder was not found.'
  }
  if (lower.includes('eacces') || lower.includes('eperm') || lower.includes('permission denied')) {
    return 'Repository folder is not accessible.'
  }
  return 'Git could not list worktrees.'
}
