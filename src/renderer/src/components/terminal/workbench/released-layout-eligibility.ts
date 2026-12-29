import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isStructuredTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { useAppStore } from '../../../store/index'
import { firstOpenFileById } from '../../../store/slices/editor/tabs/workspace-editor-files'
import { hasActiveDiffCommentDraft } from '../../diff-comments/active-diff-comment-drafts'
import {
  hasEditorFrameFlush,
  hasPendingEditorBufferChange
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { isQuickCommandEditorOpen } from '../../tab-bar/quick-commands/quick-command-editor-presence'
import { hasUnparkedEditorSlot } from './unparked-editor-slot-presence'

/** True when every group's active view is drawn outside the layout, empty, or an already-parked clean editor. */
export function layoutHoldsOnlyOverlayViews(
  worktreeId: string,
  groups: readonly TabGroup[]
): boolean {
  if (isQuickCommandEditorOpen(worktreeId)) {
    return false
  }
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const tabById = new Map<string, (typeof tabs)[number]>()
  for (const tab of tabs) {
    if (tab.contentType === 'simulator') {
      return false
    }
    tabById.set(tab.id, tab)
  }
  return groups.every((group) => {
    const active = group.activeTabId ? tabById.get(group.activeTabId) : undefined
    // Hidden empty groups already unmount SplitPaneLanding, so releasing their layout shell drops no state.
    if (active === undefined) {
      return true
    }
    if (
      active.contentType === 'terminal' ||
      active.contentType === 'room' ||
      isStructuredTab(active)
    ) {
      return true
    }
    if (active.contentType === 'editor') {
      if (
        hasUnparkedEditorSlot(worktreeId) ||
        hasActiveDiffCommentDraft(active.id) ||
        hasEditorFrameFlush(state, active.entityId) ||
        hasPendingEditorBufferChange(state, active.entityId)
      ) {
        return false
      }
      return !firstOpenFileById(state.openFiles, active.entityId)?.isDirty
    }
    return false
  })
}
