import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  isPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '../../../types'
import { openFileIndex } from './workspace-editor-files'

/** Run after the new view is drawn. Existing selections and preview replacements don't grow the group. */
export function limitEditorTabs(state: AppState, view: Tab, previous: readonly Tab[]): void {
  const limit = state.settings?.editorTabLimit ?? 0
  if (!Number.isInteger(limit) || limit < 1 || previous.some((tab) => tab.id === view.id)) {
    return
  }
  const workspace = view.worktreeId
  const group = state.groupsByWorktree[workspace]?.find((item) => item.id === view.groupId)
  if (group?.activeTabId !== view.id) {
    return
  }
  const files = openFileIndex(state.openFiles)
  const candidates = state.unifiedTabsByWorktree[workspace].filter((tab) => {
    if (
      tab.groupId !== view.groupId ||
      tab.contentType !== 'editor' ||
      tab.isPinned ||
      tab.isPreview ||
      isPendingTab(tab.id) ||
      isTabClosePending(tab.id)
    ) {
      return false
    }
    const file = files.get(tab.entityId)
    return (
      file?.mode === 'edit' &&
      !file.isDirty &&
      !file.isUntitled &&
      !file.deleteUntouchedOnClose &&
      !file.externalMutation &&
      !file.pendingOwnerMigration &&
      !file.conflict &&
      !file.liveTail &&
      !file.terminalArtifactGrantId &&
      !file.isPreview &&
      state.editorDrafts[file.id] === undefined
    )
  })
  if (candidates.length <= limit || !candidates.some((tab) => tab.id === view.id)) {
    return
  }
  // The group's recent history is oldest first. Restored tabs may predate the history.
  const recent = new Map(group.recentTabIds?.map((id, i) => [id, i]))
  const evict = candidates
    .filter((tab) => tab.id !== view.id)
    .sort(
      (a, b) => (recent.get(a.id) ?? -1) - (recent.get(b.id) ?? -1) || a.createdAt - b.createdAt
    )
    .slice(0, candidates.length - limit)
  state.closeUnifiedTabs(evict.map((tab) => tab.id))
}
