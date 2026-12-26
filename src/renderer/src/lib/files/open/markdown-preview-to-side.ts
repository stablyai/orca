import { useAppStore } from '@/store/index'
import { afterPendingGroupOpens } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { sideGroupPlacement } from '@/lib/browser/documents/side-group-placement'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'

/** Rendered Markdown beside its diff, in the same side group an HTML preview would use. */
export function openMarkdownPreviewToSide(params: {
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId?: string | null
  sourceGroupId: string | null
  placementWorkspaceId?: string
}): void {
  const state = useAppStore.getState()
  const worktreeId = params.placementWorkspaceId ?? params.worktreeId
  const side = sideGroupPlacement(state, worktreeId, params.sourceGroupId)
  if (!side) {
    return
  }
  const createdSide = side.existingSibling === null
  const targetGroupId =
    side.existingSibling ??
    state.createEmptySplitGroup(worktreeId, side.sourceGroupId, 'right', { activate: false })
  if (!targetGroupId) {
    return
  }
  state.openMarkdownPreview(
    {
      filePath: params.filePath,
      relativePath: params.relativePath,
      worktreeId: params.worktreeId,
      // Why never undefined: the preview would adopt the active runtime instead of the file's own host.
      runtimeEnvironmentId:
        params.runtimeEnvironmentId !== undefined
          ? params.runtimeEnvironmentId
          : runtimeEnvironmentIdOrLocalUnlessTwin(state, params.worktreeId),
      language: 'markdown'
    },
    { targetGroupId, placementWorkspaceId: worktreeId }
  )
  if (createdSide) {
    // Why: main may answer with a preview tab another window shows, which never fills the split.
    afterPendingGroupOpens(targetGroupId, () =>
      useAppStore.getState().closeEmptyGroup(worktreeId, targetGroupId)
    )
  }
}
