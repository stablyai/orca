import { isLiveLinkOpenGroup } from '@/lib/links/placement/link-open-intent'
import { resolveEditorOpenTargetGroupId } from '@/store/slices/editor/tabs/editor-open-target-group'
import type { OpenFileOptions } from '@/store/slices/editor/types/editor-files-slice'
import type { AppState } from '@/store/types'

export function captureDeferredEditorOpen(
  state: AppState,
  worktreeId: string,
  options: OpenFileOptions
): (latest: AppState) => OpenFileOptions | null {
  const placementId = options.placementWorkspaceId ?? worktreeId
  const targetGroupId = resolveEditorOpenTargetGroupId(state, placementId, options.targetGroupId)
  const selectedTab = (current: AppState) =>
    current.groupsByWorktree[placementId]?.find(({ id }) => id === targetGroupId)?.activeTabId
  return (latest) => {
    if (targetGroupId && !isLiveLinkOpenGroup(latest, placementId, targetGroupId)) {
      return null
    }
    const stillSelected =
      latest.activeWorktreeId === state.activeWorktreeId &&
      latest.activeGroupIdByWorktree[placementId] === state.activeGroupIdByWorktree[placementId] &&
      selectedTab(latest) === selectedTab(state)
    if (options.preview && !stillSelected) {
      return null
    }
    return { ...options, targetGroupId, selection: stillSelected ? options.selection : 'none' }
  }
}
