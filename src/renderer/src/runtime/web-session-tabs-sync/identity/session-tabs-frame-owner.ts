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

/** Rejects frames when another runtime, this app, or an ambiguous host twin owns the worktree.
 *  Ignores active host selection so selecting a remote twin cannot overwrite primary bare-key tabs. */
export function sessionTabsFrameOtherOwner(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now()
): SessionTabsFrameOwnerConflict | null {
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
    logSkipOnce(environmentId, worktreeId, 'owner is ambiguous', now)
    return { kind: 'ambiguous' }
  }
  const { endpoint, at } = ownerMatch.owner
  if (endpoint.kind === 'self') {
    logSkipOnce(environmentId, worktreeId, `owned by ${at}`, now)
    return { kind: 'self' }
  }
  if (endpoint.environmentId === environmentId) {
    return null
  }
  logSkipOnce(environmentId, worktreeId, `owned by ${endpoint.environmentId}`, now)
  return { kind: 'runtime', environmentId: endpoint.environmentId }
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
