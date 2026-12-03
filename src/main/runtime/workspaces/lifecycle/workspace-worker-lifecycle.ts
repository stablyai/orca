import type { CoordinatorRuntime } from '../../orchestration/coordinator/coordinator-runtime-contract'
import { WorktreeTerminalMutationLock } from './worktree-terminal-mutation-lock'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { pendingWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { OrchestrationError } from '../../orchestration/orchestration-error'

const locks = new WeakMap<CoordinatorRuntime, WorktreeTerminalMutationLock>()
const removing = new WeakMap<CoordinatorRuntime, Set<string>>()

export function assertWorkspaceWorkerAdmission(
  runtime: CoordinatorRuntime,
  workspaceId?: string
): void {
  const entries = removing.get(runtime)
  if (
    workspaceId
      ? entries?.has(workspaceId) || pendingWorktreeRemovals.has(workspaceId)
      : (entries?.size ?? 0) > 0 || pendingWorktreeRemovals.size > 0
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'This workspace is being removed. Wait for removal to finish before starting a worker here.',
      { effectsApplied: false }
    )
  }
}

export function markWorkspaceWorkerRemoval(
  runtime: CoordinatorRuntime,
  workspaceId: string
): () => void {
  assertWorkspaceWorkerAdmission(runtime, workspaceId)
  const entries = removing.get(runtime) ?? new Set<string>()
  removing.set(runtime, entries)
  entries.add(workspaceId)
  return () => entries.delete(workspaceId)
}

/** This is separate from PTY mutation permits: placement and deletion both use those internally. */
export async function withWorkspaceWorkerLifecycle<T>(
  runtime: CoordinatorRuntime,
  workspace: string | readonly string[] | undefined,
  operation: () => T | Promise<T>
): Promise<T> {
  let lock = locks.get(runtime)
  if (!lock) {
    lock = new WorktreeTerminalMutationLock()
    locks.set(runtime, lock)
  }
  const keys = (typeof workspace === 'string' ? [workspace] : (workspace ?? []))
    .map(normalizeWorkspaceSessionKeyToWorkspaceId)
    .sort()
  const releases = [await lock.acquire('', keys.length ? 'shared' : 'exclusive')]
  try {
    for (const key of new Set(keys)) {
      releases.push(await lock.acquire(key, 'exclusive'))
    }
    return await operation()
  } finally {
    for (const release of releases.toReversed()) {
      release()
    }
  }
}
