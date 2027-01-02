import { useAppStore } from '@/store/index'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'

/** The heading a `file.md#heading` link armed for this markdown view, or null. */
export function usePendingMarkdownAnchor(
  fileId: string,
  viewStateId: string,
  worktreeId: string
): PendingMarkdownAnchor | null {
  return useAppStore((s) => {
    const pending = s.pendingMarkdownAnchor
    if (pending?.fileId !== fileId) {
      return null
    }
    if (pending.viewStateId) {
      return pending.viewStateId === viewStateId ? pending : null
    }
    // Why: split panes can show the same file; the link opened it in the active group, so only that view takes it.
    const activeTabId = selectActiveTabForWorktree(s, worktreeId)?.id
    return activeTabId === undefined || activeTabId === viewStateId ? pending : null
  })
}
