// A moved text whose file no tab shows goes to recovery when a frame draws its workspace. No frame does
// that for a workspace without tabs: the server lists no layout or an empty one, as when it left this window.

import { useAppStore } from '@/store/index'
import { unseenMovedText } from '@/store/slices/editor/hydration/moved-project-edits'
import { buildLayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import { buildLayoutFrameStorePatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { layoutViewAndFactsOfStore } from '@/store/workspace-layout/frames/workspace-layout-frame-store-view'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { isShownInAnotherWindow } from '../frames/layout-frame-source-holds'
import { serverShowsNoTabs } from './awaited-server-frames'

const EMPTY_GROUP = 'empty'

const withoutTabs = (worktreeId: string): PublishedWorkspaceLayout => ({
  worktreeId,
  groups: [{ id: EMPTY_GROUP, tabIds: [] }],
  groupLayout: { type: 'leaf', groupId: EMPTY_GROUP },
  tabs: [],
  editorFiles: [],
  browserTabs: []
})

export function strandTextsOfWorkspacesWithoutTabs(): void {
  const state = useAppStore.getState()
  const layouts: Record<string, PublishedWorkspaceLayout> = {}
  for (const file of state.openFiles) {
    const { worktreeId, runtimeEnvironmentId } = file
    if (
      runtimeEnvironmentId &&
      unseenMovedText(file, state.editorDrafts) !== undefined &&
      serverShowsNoTabs(runtimeEnvironmentId, worktreeId) &&
      !isShownInAnotherWindow(worktreeId, toRuntimeExecutionHostId(runtimeEnvironmentId))
    ) {
      layouts[worktreeId] = withoutTabs(worktreeId)
    }
  }
  const keys = Object.keys(layouts)
  if (keys.length > 0) {
    const slices = buildLayoutFrameSlices({ layouts, ...layoutViewAndFactsOfStore(state, keys) })
    // No key: only the files are compared with the empty layout, and nothing is drawn.
    useAppStore.setState(buildLayoutFrameStorePatch(state, slices, []))
  }
}
