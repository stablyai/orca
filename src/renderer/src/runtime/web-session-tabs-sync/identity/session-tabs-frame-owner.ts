import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { resolveOwner, someWorktreeCopy } from '@/lib/workspace/ownership/resolve-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { directHostByRelayedWslHost } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-direct-hosts'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

type SessionTabsFrameOwnerState = WorktreeRuntimeOwnerState &
  Pick<
    AppState,
    'browserTabsByWorktree' | 'browserPagesByWorkspace' | 'remoteBrowserPageHandlesByPageId'
  >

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

/** The other runtime this client positively knows owns the worktree; null otherwise. Read fresh per
 *  frame, so a workspace that moves hosts takes its new owner's first frame. */
export function otherRuntimeOwningWorktree(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string
): string | null {
  const owner = parseRoutableExecutionHostId(getKnownExecutionHostIdForWorktree(state, worktreeId))
  return owner?.kind === 'runtime' && owner.environmentId !== environmentId
    ? owner.environmentId
    : null
}

/** The runtime lists its own copy of this workspace id, so its frame is about that copy. */
export function listsOwnCopy(
  state: WorktreeRuntimeOwnerState,
  environmentId: string,
  worktreeId: string
): boolean {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const scope = parseWorkspaceKey(worktreeId)
  return scope?.type === 'folder'
    ? findFolderWorkspaceOwner(state, scope.folderWorkspaceId, hostId) !== null
    : someWorktreeCopy(
        state,
        worktreeId,
        (row) => row.runtimeOwnerEnvironmentId === environmentId || row.hostId === hostId
      )
}

/** Pages this window drew from a paired desktop, by their id there. One drawn before that desktop
 *  listed its own copy stays that desktop's to close. */
export function drawnPairedDesktopPageIds(
  state: SessionTabsFrameOwnerState,
  environmentId: string,
  worktreeId: string
): ReadonlySet<string> {
  return new Set(
    (state.browserTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => tab.isPairedDesktopPage)
      .flatMap((tab) => state.browserPagesByWorkspace[tab.id] ?? [])
      .flatMap((page) => {
        const handle = state.remoteBrowserPageHandlesByPageId[page.id]
        return handle?.environmentId === environmentId ? [handle.remotePageId] : []
      })
  )
}

/** Whether a non-owner runtime's frame may pass to `scopeSessionTabsFrame` for its own pages (#77165). */
function mayCarryPairedDesktopBrowserPages(
  state: SessionTabsFrameOwnerState,
  environmentId: string,
  worktreeId: string,
  ownerEnvironmentId: string
): boolean {
  return (
    !parseRelayedWslHostEnvironmentId(ownerEnvironmentId) &&
    (!listsOwnCopy(state, environmentId, worktreeId) ||
      drawnPairedDesktopPageIds(state, environmentId, worktreeId).size > 0)
  )
}

function listsLocalCopy(state: WorktreeRuntimeOwnerState, worktreeId: string): boolean {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return findFolderWorkspaceOwner(state, scope.folderWorkspaceId, 'local') !== null
  }
  const isLocalClient = !getPairedWebClientEnvironmentId(state)
  return someWorktreeCopy(
    state,
    worktreeId,
    (row) =>
      row.hostId === 'local' ||
      (isLocalClient && !row.hostId?.trim() && !row.runtimeOwnerEnvironmentId?.trim())
  )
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

/** Rejects frames when this app, an ambiguous local/unselected twin, or a relayed/own-copy other
 *  runtime owns the worktree. Allows paired-desktop browser pages (#77165) and selected remote-only
 *  copies when no local row competes. */
export function sessionTabsFrameOtherOwner(
  state: SessionTabsFrameOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now(),
  statuses: RuntimeStatuses = readAppRuntimeStatuses()
): SessionTabsFrameOwnerConflict | null {
  const result = evaluateFrameOwnerConflict(state, environmentId, worktreeId, statuses)
  if (!result) {
    return null
  }
  if (
    result.conflict.kind === 'runtime' &&
    mayCarryPairedDesktopBrowserPages(
      state,
      environmentId,
      worktreeId,
      result.conflict.environmentId
    )
  ) {
    return null
  }
  if (result.conflict.kind === 'ambiguous' && !listsLocalCopy(state, worktreeId)) {
    const selected =
      state.activeWorktreeId === worktreeId
        ? parseRoutableExecutionHostId(state.activeWorkspaceExecutionHostId)
        : null
    if (selected?.kind === 'runtime') {
      if (
        selected.environmentId === environmentId ||
        mayCarryPairedDesktopBrowserPages(state, environmentId, worktreeId, selected.environmentId)
      ) {
        return null
      }
      logSkipOnce(environmentId, worktreeId, `owned by ${selected.environmentId}`, now)
      return { kind: 'runtime', environmentId: selected.environmentId }
    }
  }
  logSkipOnce(environmentId, worktreeId, result.reason, now)
  return result.conflict
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
