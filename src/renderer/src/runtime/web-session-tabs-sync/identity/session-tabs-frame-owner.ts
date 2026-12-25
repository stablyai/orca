import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { directHostByRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-direct-hosts'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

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

/** True only when every competing row for the worktree belongs to one verified direct/relayed WSL server process. */
function isVerifiedSameProcessWslDualRoute(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  statuses: RuntimeStatuses
): boolean {
  const directByRelayed = directHostByRelayedWslHost(state, statuses)
  if (directByRelayed.size === 0) {
    return false
  }
  const rows = [
    ...findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId),
    ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId)
  ]
  if (rows.length < 2) {
    return false
  }
  const candidateHostId = toRuntimeExecutionHostId(environmentId)
  const candidateCanonical = directByRelayed.get(candidateHostId) ?? candidateHostId
  let sawCandidate = false
  let sawDirect = false
  let sawRelayed = false
  for (const row of rows) {
    const parsedHost = parseRoutableExecutionHostId(row.hostId)
    if (parsedHost?.kind !== 'runtime') {
      return false
    }
    const stampedOwner = row.runtimeOwnerEnvironmentId?.trim()
    if (stampedOwner && stampedOwner !== parsedHost.environmentId) {
      return false
    }
    const rowHostId = toRuntimeExecutionHostId(parsedHost.environmentId)
    const isRelayed = directByRelayed.has(rowHostId)
    const canonical = directByRelayed.get(rowHostId) ?? rowHostId
    if (canonical !== candidateCanonical) {
      return false
    }
    sawCandidate ||= rowHostId === candidateHostId
    sawRelayed ||= isRelayed
    sawDirect ||= !isRelayed
  }
  return sawCandidate && sawDirect && sawRelayed
}

function evaluateFrameOwnerConflict(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  statuses: RuntimeStatuses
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
    if (isVerifiedSameProcessWslDualRoute(state, environmentId, worktreeId, statuses)) {
      return null
    }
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
  worktreeId: string,
  statuses: RuntimeStatuses = readAppRuntimeStatuses()
): SessionTabsFrameOwnerConflict | null {
  return evaluateFrameOwnerConflict(state, environmentId, worktreeId, statuses)?.conflict ?? null
}

/** Rejects frames when another runtime, this app, or an ambiguous host twin owns the worktree.
 *  Ignores active host selection so selecting a remote twin cannot overwrite primary bare-key tabs. */
export function sessionTabsFrameOtherOwner(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now(),
  statuses: RuntimeStatuses = readAppRuntimeStatuses()
): SessionTabsFrameOwnerConflict | null {
  const result = evaluateFrameOwnerConflict(state, environmentId, worktreeId, statuses)
  if (!result) {
    return null
  }
  logSkipOnce(environmentId, worktreeId, result.reason, now)
  return result.conflict
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
