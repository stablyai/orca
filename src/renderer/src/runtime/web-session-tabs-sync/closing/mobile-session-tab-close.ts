import type { AppState } from '../../../store/types'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const EDITOR_SESSION_CONTENT_TYPES = new Set([
  'editor',
  'diff',
  'conflict-review',
  'check-details',
  'git-graph'
])

export function closeMobileSessionTabInStore(
  store: Pick<AppState, 'unifiedTabsByWorktree' | 'openFiles' | 'closeFile' | 'closeUnifiedTab'> &
    WorktreeRuntimeOwnerState,
  worktreeId: string,
  tabId: string,
  options?: { preserveUnsavedDraft?: boolean }
): boolean {
  const workspaceTabs = store.unifiedTabsByWorktree[worktreeId] ?? []
  if (
    workspaceTabs.some(
      (tab) => (tab.id === tabId || tab.entityId === tabId) && isBotChatTab(tab, store)
    )
  ) {
    return false
  }
  const closeOpts = options?.preserveUnsavedDraft ? { preserveUnsavedDraft: true } : undefined
  const exactTab = workspaceTabs.find((tab) => tab.id === tabId)
  if (exactTab) {
    return store.closeUnifiedTab(exactTab.id, closeOpts) !== null
  }
  const fileTabs = workspaceTabs.filter(
    (tab) => tab.entityId === tabId && EDITOR_SESSION_CONTENT_TYPES.has(tab.contentType)
  )
  if (fileTabs.length > 0) {
    let closed = false
    for (const tab of fileTabs) {
      if (store.closeUnifiedTab(tab.id, closeOpts) !== null) {
        closed = true
      }
    }
    return closed
  }

  const fallbackFile = store.openFiles.find(
    (file) => file.worktreeId === worktreeId && file.id === tabId
  )
  if (fallbackFile) {
    // Fallback openFiles tabs can outlive unified wrappers; mobile must close the source file too.
    store.closeFile(fallbackFile.id, {
      placementWorkspaceId: worktreeId,
      ...(options?.preserveUnsavedDraft ? { preserveUnsavedDraft: true } : {})
    })
    return true
  }

  return false
}
