import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const SKIP_LOG_INTERVAL_MS = 60_000
const lastSkipLogAt = new Map<string, number>()

export type SessionTabsFrameOwnerConflict =
  | { kind: 'runtime'; environmentId: string }
  | { kind: 'self' }
  | { kind: 'ambiguous' }

function logSkipOnce(environmentId: string, worktreeId: string, reason: string, now: number): void {
  const key = `${environmentId}\u0000${worktreeId}`
  const last = lastSkipLogAt.get(key)
  if (last === undefined || now - last >= SKIP_LOG_INTERVAL_MS) {
    lastSkipLogAt.set(key, now)
    console.info(
      `[web-session-tabs-sync] skipped host ${environmentId}'s frame for ${worktreeId}: ${reason}`
    )
  }
}

function evaluateFrameOwnerConflict(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string
): { conflict: SessionTabsFrameOwnerConflict; reason: string } | null {
  const ownerMatch = resolveOwner(
    state.activeWorkspaceExecutionHostId
      ? { ...state, activeWorkspaceExecutionHostId: null }
      : state,
    { workspaceId: worktreeId }
  )
  if (ownerMatch.kind === 'missing') {
    return null
  }
  if (ownerMatch.kind === 'ambiguous') {
    return { conflict: { kind: 'ambiguous' }, reason: 'owner is ambiguous' }
  }
  const { endpoint, at } = ownerMatch.owner
  if (endpoint.kind === 'self') {
    return { conflict: { kind: 'self' }, reason: `owned by ${at}` }
  }
  if (endpoint.environmentId === environmentId) {
    return null
  }
  return {
    conflict: { kind: 'runtime', environmentId: endpoint.environmentId },
    reason: `owned by ${endpoint.environmentId}`
  }
}

/** Pure ownership check shared by projection and managed-browser creation; ignores active host selection. */
export function resolveSessionTabsFrameOwnerConflict(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string
): SessionTabsFrameOwnerConflict | null {
  return evaluateFrameOwnerConflict(state, environmentId, worktreeId)?.conflict ?? null
}

/** Rejects frames when another runtime, this app, or an ambiguous host twin owns the worktree.
 *  Ignores active host selection so selecting a remote twin cannot overwrite primary bare-key tabs. */
export function sessionTabsFrameOtherOwner(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now()
): SessionTabsFrameOwnerConflict | null {
  const result = evaluateFrameOwnerConflict(state, environmentId, worktreeId)
  if (!result) {
    return null
  }
  logSkipOnce(environmentId, worktreeId, result.reason, now)
  return result.conflict
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
