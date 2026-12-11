import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { structuredLaunchSlotSignatures } from '../../agent-session/launch/structured-agent-session-launch-persistence'
import type { WorkspaceSessionSnapshot } from './workspace-session'
import { isBrowserWorkspaceStaged } from './workspace-session-keyed-globals'
import {
  buildUnifiedTabSessionData,
  type PersistedUnifiedTabSessionData,
  type UnifiedTabSessionCache
} from './workspace-session-unified-tabs'

function sameFilePlacements(
  previous: readonly OpenFile[] | undefined | null,
  next: readonly OpenFile[]
): boolean {
  return (
    previous === next ||
    (previous?.length === next.length &&
      next.every((file, index) => {
        const before = previous[index]
        return (
          before === file ||
          (before.id === file.id &&
            before.worktreeId === file.worktreeId &&
            before.mode === file.mode &&
            getOpenFileExecutionHostId(before) === getOpenFileExecutionHostId(file))
        )
      }))
  )
}

export function buildPersistedUnifiedTabSessionEntries(
  snapshot: WorkspaceSessionSnapshot,
  worktreeIds: ReadonlySet<string>,
  cache: UnifiedTabSessionCache
): PersistedUnifiedTabSessionData | null {
  const { placementTargets } = cache
  if (
    !placementTargets ||
    !sameFilePlacements(cache.placementFiles, snapshot.openFiles) ||
    cache.browserPages !== snapshot.browserPagesByWorkspace ||
    cache.browserHandles !== snapshot.remoteBrowserPageHandlesByPageId
  ) {
    return null
  }
  cache.placementFiles = snapshot.openFiles
  const sourceTabs: Record<string, Tab[]> = {}
  for (const worktreeId of worktreeIds) {
    const liveTabs =
      snapshot.unifiedTabsByWorktree[worktreeId] ?? (ORCA_LAYOUT_OWNER_IS_MAIN ? [] : undefined)
    if (
      !liveTabs ||
      placementTargets.has(worktreeId) ||
      liveTabs.some((tab) => {
        if (tab.contentType === 'browser') {
          // The whole build drops only staged browser tabs (withoutStagedBrowserTabs).
          return !ORCA_LAYOUT_OWNER_IS_MAIN || isBrowserWorkspaceStaged(snapshot, tab.entityId)
        }
        if (!isEditorTabContentType(tab.contentType)) {
          return false
        }
        const owner = openFileIndex(snapshot.openFiles).get(tab.entityId)?.worktreeId
        return owner !== undefined && owner !== worktreeId
      })
    ) {
      return null
    }
    sourceTabs[worktreeId] = liveTabs
  }
  const slots = structuredLaunchSlotSignatures()
  if (cache.slots !== slots) {
    return null
  }
  const data = buildUnifiedTabSessionData(
    snapshot,
    sourceTabs,
    snapshot.groupsByWorktree,
    cache,
    worktreeIds,
    slots
  )
  const { unifiedTabs } = data
  for (const worktreeId of worktreeIds) {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN && (!unifiedTabs || !Object.hasOwn(unifiedTabs, worktreeId))) {
      return null
    }
  }
  return data
}
