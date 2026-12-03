import type { AppState } from '../../types'
import type { TerminalSlice, TerminalStoreGet } from '../terminal-state'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  dropCreatedTabSelectionById,
  pendingCreatedTab
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { commitTerminalSurfaceClose } from './terminal-surface-close-intent'

/** Record terminal closes via main layout.apply, with legacy intent fallback for server-routed twins; return false for paired-server layouts. */
export function recordTerminalTabCloseThroughLayoutOwner(
  state: WorktreeRuntimeOwnerState & Pick<AppState, 'unifiedTabsByWorktree'>,
  worktreeId: string,
  tabId: string,
  reason: 'user' | 'cleanup'
): boolean {
  // Main's layout names a tab by its tab-bar entry, which a legacy terminal's id can differ from.
  const entryId =
    state.unifiedTabsByWorktree[worktreeId]?.find(
      (entry) => entry.contentType === 'terminal' && entry.entityId === tabId
    )?.id ?? tabId
  const keep = (): void => {}
  return sendLayoutApply(
    state,
    worktreeId,
    { type: 'closeTabs', tabIds: [entryId], recordClose: reason },
    {
      apply: keep,
      asToday: () => commitTerminalSurfaceClose(worktreeId, { kind: 'tab', tabId }, reason),
      drawn: true
    }
  )
}

/** Route closeTab for an in-flight main-first create so cleanup before main's frame never leaves an orphan tab. */
export function closePendingCreatedTerminalTab(
  get: TerminalStoreGet,
  tabId: string,
  opts: Parameters<TerminalSlice['closeTab']>[1]
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const pending = pendingCreatedTab(tabId)
  if (!pending) {
    return false
  }
  if (get().tabsByWorktree[pending.worktreeId]?.some((entry) => entry.id === tabId)) {
    return false
  }
  dropCreatedTabSelectionById(tabId)
  const closeReason = opts?.reason ?? 'user'
  const intentReason = closeReason === 'pty-exit' ? null : closeReason
  void pending.settled.then((outcome) => {
    if (outcome === 'dropped') {
      return
    }
    const latest = get()
    if (
      outcome === 'local' ||
      latest.tabsByWorktree[pending.worktreeId]?.some((entry) => entry.id === tabId)
    ) {
      latest.closeTab(tabId, opts)
      return
    }
    if (intentReason && opts?.remoteCloseOwnedByHost !== true) {
      recordTerminalTabCloseThroughLayoutOwner(latest, pending.worktreeId, tabId, intentReason)
    }
  })
  return true
}
