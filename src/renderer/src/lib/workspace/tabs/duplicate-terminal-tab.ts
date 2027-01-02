import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import type { AppStoreGet } from '@/store/types'

/**
 * Open a fresh terminal in the source tab's group, anchored right after it and
 * carrying the source's shell. Returns false when the tab is not a terminal.
 */
export async function duplicateTerminalTabInWorkspace(
  get: AppStoreGet,
  worktreeId: string,
  unifiedTabId: string
): Promise<boolean> {
  const state = get()
  const unified = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (tab) => tab.id === unifiedTabId
  )
  if (!unified || unified.contentType !== 'terminal') {
    return false
  }
  const terminal = (state.tabsByWorktree[worktreeId] ?? []).find(
    (tab) => tab.id === unified.entityId
  )
  await openNewTerminalTabInWorkspace(get, worktreeId, unified.groupId, {
    ...(terminal?.shellOverride ? { shell: terminal.shellOverride } : {}),
    afterTabId: unifiedTabId
  })
  return true
}
