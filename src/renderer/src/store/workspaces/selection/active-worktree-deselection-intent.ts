import {
  findFirstIndexedWorktree,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '../catalog/workspace-record-fields'
import type { AppState } from '../../types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

// Automatic process-exit deselection allows handoff; user-cleared selection must remain cleared.
let automaticDeselectionDepth = 0

export function runAsAutomaticDeselection<T>(clear: () => T): T {
  automaticDeselectionDepth += 1
  try {
    return clear()
  } finally {
    automaticDeselectionDepth -= 1
  }
}

export function isAutomaticDeselection(): boolean {
  return automaticDeselectionDepth > 0
}

export function isAutomaticWorktreeClear(next: AppState, prev: AppState): boolean {
  const id = prev.activeWorktreeId
  if (
    !id ||
    next.activeWorktreeId !== null ||
    (next.activeWorkspaceKey !== null && next.activeWorkspaceKey !== prev.activeWorkspaceKey) ||
    (next.activeWorkspaceExecutionHostId !== null &&
      next.activeWorkspaceExecutionHostId !== prev.activeWorkspaceExecutionHostId)
  ) {
    return false
  }
  if (isAutomaticDeselection()) {
    return true
  }
  const host = prev.activeWorkspaceExecutionHostId
  const listed = (state: AppState) =>
    host
      ? findIndexedWorktreeOwnerForHost(selectWorktreesByRepo(state), id, host)
      : findFirstIndexedWorktree(selectWorktreesByRepo(state), id)
  return !!listed(prev) && !listed(next)
}

export type EnclosingWorktreeRemoval = { hostId: ExecutionHostId; repoId?: string }
type IntentListener = (scope: EnclosingWorktreeRemoval | null, entering: boolean) => void
const intentListeners = new Set<IntentListener>()

export function subscribeWorktreeDeselectionIntent(listener: IntentListener): () => void {
  intentListeners.add(listener)
  return () => {
    intentListeners.delete(listener)
  }
}

export function cancelActiveWorktreeRemoval(): void {
  if (!isAutomaticDeselection()) {
    intentListeners.forEach((listener) => listener(null, true))
  }
}

// Each caller owns a finite operation; unrelated hosts remain eligible during its awaits.
export function beginEnclosingWorktreeRemoval(scope: EnclosingWorktreeRemoval): () => void {
  intentListeners.forEach((listener) => listener(scope, true))
  return () => intentListeners.forEach((listener) => listener(scope, false))
}

export async function runEnclosingWorktreeRemoval<T>(
  scope: EnclosingWorktreeRemoval | null,
  remove: () => Promise<T>
): Promise<T> {
  const finish = scope ? beginEnclosingWorktreeRemoval(scope) : undefined
  try {
    return await remove()
  } finally {
    finish?.()
  }
}
