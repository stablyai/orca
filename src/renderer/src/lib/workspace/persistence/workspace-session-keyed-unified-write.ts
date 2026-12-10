import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { structuredLaunchSlotSignatures } from '../../agent-session/launch/structured-agent-session-launch-persistence'
import type { WorkspaceSessionSnapshot } from './workspace-session'
import { SEAM_UNIFIED_TAB_OUTPUT_FIELDS } from './workspace-session-keyed-scopes'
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

function hasStagedBrowserPage(snapshot: WorkspaceSessionSnapshot, workspaceId: string): boolean {
  const handles = snapshot.remoteBrowserPageHandlesByPageId ?? {}
  return (snapshot.browserPagesByWorkspace[workspaceId] ?? []).some(
    (page) => handles[page.id]?.staged === true
  )
}

export function buildPersistedUnifiedTabSessionEntries(
  snapshot: WorkspaceSessionSnapshot,
  worktreeIds: ReadonlySet<string>,
  cache: UnifiedTabSessionCache
): { data: PersistedUnifiedTabSessionData; removals: Record<string, string[]> } | null {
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
    const liveTabs = snapshot.unifiedTabsByWorktree[worktreeId]
    if (placementTargets.has(worktreeId)) {
      return null
    }
    if (!liveTabs) {
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        return null
      }
      sourceTabs[worktreeId] = []
      continue
    }
    if (
      liveTabs.some((tab) => {
        if (tab.contentType === 'browser') {
          // The whole build drops staged browser tabs (withoutStagedBrowserTabs); only those need it.
          return !ORCA_LAYOUT_OWNER_IS_MAIN || hasStagedBrowserPage(snapshot, tab.entityId)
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
  const removals: Record<string, string[]> = {}
  for (const worktreeId of worktreeIds) {
    if (!unifiedTabs || !Object.hasOwn(unifiedTabs, worktreeId)) {
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
        return null
      }
      for (const field of SEAM_UNIFIED_TAB_OUTPUT_FIELDS) {
        ;(removals[field] ??= []).push(worktreeId)
      }
    }
  }
  return { data, removals }
}
