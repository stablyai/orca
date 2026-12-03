import { WorktreeTerminalMutationLock } from './worktree-terminal-mutation-lock'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { pendingWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../orca-runtime'

const locks = new WeakMap<OrcaRuntimeService, WorktreeTerminalMutationLock>()
const removing = new WeakMap<OrcaRuntimeService, Set<string>>()

export function assertWorkspaceWorkerAdmission(
  runtime: OrcaRuntimeService,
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
  runtime: OrcaRuntimeService,
  workspaceId: string
): () => void {
  assertWorkspaceWorkerAdmission(runtime, workspaceId)
  let entries = removing.get(runtime)
  if (!entries) {
    entries = new Set()
    removing.set(runtime, entries)
  }
  entries.add(workspaceId)
  const active = entries
  return () => active.delete(workspaceId)
}

/** This is separate from PTY mutation permits: placement and deletion both use those internally. */
export async function withWorkspaceWorkerLifecycle<T>(
  runtime: OrcaRuntimeService,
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
