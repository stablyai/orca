import {
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { someWorktreeCopy } from '@/lib/workspace/ownership/resolve-owner'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { AppState } from '@/store/types'

type SessionTabsFrameOwnerState = WorktreeRuntimeOwnerState &
  Pick<
    AppState,
    'browserTabsByWorktree' | 'browserPagesByWorkspace' | 'remoteBrowserPageHandlesByPageId'
  >

const SKIP_LOG_INTERVAL_MS = 60_000
const lastSkipLogAt = new Map<string, number>()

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

/** The owner whose frames alone draw this worktree: a relayed WSL host, whose paired machine
 *  republishes a partial copy, or the selected one of two copies. Null otherwise: any other owner
 *  lacks a paired desktop's own pages, so that desktop's frame applies (#77165). */
export function sessionTabsFrameOtherOwner(
  state: SessionTabsFrameOwnerState,
  environmentId: string,
  worktreeId: string,
  now = Date.now()
): string | null {
  const owner = otherRuntimeOwningWorktree(state, environmentId, worktreeId)
  if (
    !owner ||
    (!parseRelayedWslHostEnvironmentId(owner) &&
      (!listsOwnCopy(state, environmentId, worktreeId) ||
        drawnPairedDesktopPageIds(state, environmentId, worktreeId).size > 0))
  ) {
    return null
  }
  const key = `${environmentId}\u0000${worktreeId}`
  const last = lastSkipLogAt.get(key)
  if (last === undefined || now - last >= SKIP_LOG_INTERVAL_MS) {
    lastSkipLogAt.set(key, now)
    console.info(
      `[web-session-tabs-sync] skipped host ${environmentId}'s frame for ${worktreeId}: owned by ${owner}`
    )
  }
  return owner
}

export function resetSessionTabsFrameOwnerLogForTests(): void {
  lastSkipLogAt.clear()
}
