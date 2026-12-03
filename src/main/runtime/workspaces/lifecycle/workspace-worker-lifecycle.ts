import type { CoordinatorRuntime } from '../../orchestration/coordinator/coordinator-runtime-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { WorktreeTerminalMutationLock } from './worktree-terminal-mutation-lock'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  workspaceKeyOfRow
} from '../../../../shared/workspace/identity/workspace-scope'
import { pendingWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { OrchestrationError } from '../../orchestration/orchestration-error'

type WorkspaceOwner = CoordinatorRuntime | { readWorkerWorkspaceScope(id: string): string[] }
const locks = new WeakMap<WorkspaceOwner, WorktreeTerminalMutationLock>()
const removing = new WeakMap<WorkspaceOwner, Set<string>>()

export function workerWorkspaceScope(
  store: Pick<RuntimeStore, 'getWorkspaceLineage' | 'getWorktreeLineage'> | null,
  workspaceId: string
): string[] {
  const scope = new Set<string>()
  let id = normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId)
  while (id && !scope.has(id)) {
    scope.add(id)
    const parent =
      store?.getWorkspaceLineage?.(workspaceKeyOfRow(id))?.parentWorkspaceKey ??
      store?.getWorktreeLineage?.(id)?.parentWorktreeId
    id = parent ? normalizeWorkspaceSessionKeyToWorkspaceId(parent) : ''
  }
  return [...scope]
}

function assertAdmission(runtime: WorkspaceOwner, scope: readonly string[]): void {
  const entries = removing.get(runtime)
  if (
    scope.length
      ? scope.some((id) => entries?.has(id) || pendingWorktreeRemovals.has(id))
      : entries?.size || pendingWorktreeRemovals.size
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'This workspace is being removed. Wait for removal to finish before starting or moving work here.',
      { effectsApplied: false }
    )
  }
}

export function markWorkspaceWorkerRemoval(runtime: WorkspaceOwner, id: string): () => void {
  const entries = removing.get(runtime) ?? new Set<string>()
  removing.set(runtime, entries.add(id))
  return () => entries.delete(id)
}

export function admitWorkspaceWorker<T>(
  runtime: CoordinatorRuntime & { readWorkerWorkspaceScope?(id: string): string[] },
  locate: () => string | null | undefined,
  operation: () => T | Promise<T>
): Promise<T> {
  const scope = () => {
    const id = locate()
    return id ? (runtime.readWorkerWorkspaceScope?.(id) ?? [id]) : []
  }
  return withRevalidatedWorkerScope(runtime, scope, operation)
}

/** Separate from PTY permits, which deletion and placement already take. */
export async function withRevalidatedWorkerScope<T>(
  runtime: WorkspaceOwner,
  readScope: () => string[],
  operation: () => T | Promise<T>,
  exclusive?: string
): Promise<T> {
  const original = readScope()
  const lock = locks.get(runtime) ?? new WorktreeTerminalMutationLock()
  locks.set(runtime, lock)
  const releases: (() => void)[] = []
  try {
    for (const key of [...new Set(original)].sort()) {
      releases.push(await lock.acquire(key, key === exclusive ? 'exclusive' : 'shared'))
    }
    if (original.join('\n') !== readScope().join('\n')) {
      throw new Error('The workspace moved while preparing this operation. Retry it.')
    }
    assertAdmission(runtime, original)
    return await operation()
  } finally {
    releases.toReversed().forEach((release) => release())
  }
}
