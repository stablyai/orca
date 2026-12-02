import { isLiveLinkOpenGroup } from '@/lib/links/placement/link-open-intent'
import { resolveEditorOpenTargetGroupId } from '@/store/slices/editor/tabs/editor-open-target-group'
import type { OpenFileOptions } from '@/store/slices/editor/types/editor-files-slice'
import type { AppState } from '@/store/types'

type EditorOpenState = Pick<
  AppState,
  | 'activeWorktreeId'
  | 'groupsByWorktree'
  | 'activeGroupIdByWorktree'
  | 'unifiedTabsByWorktree'
  | 'layoutByWorktree'
>

export function captureDeferredEditorOpen(
  state: EditorOpenState,
  worktreeId: string,
  options: OpenFileOptions
): (latest: EditorOpenState, preview?: boolean) => OpenFileOptions | null {
  const placementId = options.placementWorkspaceId ?? worktreeId
  const targetGroupId = resolveEditorOpenTargetGroupId(state, placementId, options.targetGroupId)
  const activeGroupId = state.activeGroupIdByWorktree[placementId]
  const selectedTab = (current: EditorOpenState, groupId: string | undefined) =>
    current.groupsByWorktree[placementId]?.find(({ id }) => id === groupId)?.activeTabId
  const activeTab = selectedTab(state, activeGroupId)
  const targetTab = selectedTab(state, targetGroupId)
  return (latest, preview = options.preview) => {
    if (targetGroupId && !isLiveLinkOpenGroup(latest, placementId, targetGroupId)) {
      return null
    }
    const stillSelected =
      latest.activeWorktreeId === state.activeWorktreeId &&
      latest.activeGroupIdByWorktree[placementId] === activeGroupId &&
      selectedTab(latest, activeGroupId) === activeTab &&
      selectedTab(latest, targetGroupId) === targetTab
    if (preview && !stillSelected) {
      return null
    }
    return {
      ...options,
      preview,
      targetGroupId,
      focusEditor: stillSelected ? options.focusEditor : false,
      selection: stillSelected ? options.selection : 'none'
    }
  }
}
