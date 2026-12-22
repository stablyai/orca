import type { AppState } from '@/store/types'
import { resolveMarkdownPreviewTarget } from '@/store/slices/editor/file-ids/editor-file-ids'
import { resolveEditorOpenTargetGroupId } from '@/store/slices/editor/tabs/editor-open-target-group'

type PreviewFile = Parameters<AppState['openMarkdownPreview']>[0]

export async function openDroppedMarkdownPreview(
  getState: () => AppState,
  file: PreviewFile,
  placementWorkspaceId: string
): Promise<boolean> {
  const state = getState()
  const runtimeEnvironmentId =
    file.runtimeEnvironmentId === null
      ? null
      : (file.runtimeEnvironmentId ??
        state.settings?.activeRuntimeEnvironmentId?.trim() ??
        undefined)
  const { id } = resolveMarkdownPreviewTarget(state, file, runtimeEnvironmentId)
  const groupId = resolveEditorOpenTargetGroupId(state, placementWorkspaceId)
  return new Promise<boolean>((resolve) => {
    try {
      const accepted = state.openMarkdownPreview(file, {
        placementWorkspaceId,
        onPlaced: (tabId) => {
          const settled = getState()
          resolve(
            Boolean(tabId) &&
              settled.openFiles.some(
                (entry) => entry.id === id && entry.mode === 'markdown-preview'
              ) &&
              (settled.unifiedTabsByWorktree[placementWorkspaceId] ?? []).some(
                (tab) =>
                  tab.id === tabId &&
                  tab.entityId === id &&
                  tab.contentType === 'editor' &&
                  (!groupId || tab.groupId === groupId)
              )
          )
        }
      })
      if (!accepted) {
        resolve(false)
      }
    } catch {
      resolve(false)
    }
  })
}
