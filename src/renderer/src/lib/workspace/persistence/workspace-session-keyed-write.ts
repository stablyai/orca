import { TERMINAL_TITLE_SCOPE } from './workspace-session-title-partitions'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { SessionRelevantField, WorkspaceSessionSnapshot } from './workspace-session'
import type { WorkspaceSessionFieldEntries } from './workspace-session-acknowledged-entries'
import { sanitizeTabs } from './workspace-session-sanitized-tabs'
import { structuredLaunchSlotSignatures } from '../../agent-session/launch/structured-agent-session-launch-persistence'
import {
  buildUnifiedTabSessionData,
  type PersistedUnifiedTabSessionData,
  type UnifiedTabSessionCache
} from './workspace-session-unified-tabs'
import type { TitleChangeScope } from './session-write-tab-changes'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { collectTeammateViewTabIds } from '../../../../../shared/workspace-session/strip-teammate-view-session-entries'

export function buildWorkspaceSessionKeyedWrite(
  snapshot: WorkspaceSessionSnapshot,
  scopes: ReadonlyMap<SessionRelevantField, TitleChangeScope>,
  unifiedTabSessionCache: UnifiedTabSessionCache
): WorkspaceSessionFieldEntries | null {
  const entries: Partial<Pick<WorkspaceSessionState, 'tabsByWorktree'>> &
    PersistedUnifiedTabSessionData = {}
  for (const [field, scope] of scopes) {
    if (field === TERMINAL_TITLE_SCOPE) {
      const sanitized: WorkspaceSessionState['tabsByWorktree'] = {}
      for (const worktreeId of scope) {
        const tabs = snapshot.tabsByWorktree[worktreeId]
        if (!tabs) {
          return null
        }
        sanitized[worktreeId] = sanitizeTabs(tabs)
      }
      entries[field] = sanitized
      continue
    }
    const unified = buildPersistedUnifiedTabSessionEntries(snapshot, scope, unifiedTabSessionCache)
    if (!unified) {
      return null
    }
    Object.assign(entries, unified)
  }
  return collectTeammateViewTabIds(entries).size === 0 ? entries : null
}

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

function buildPersistedUnifiedTabSessionEntries(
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
  const files = openFileIndex(snapshot.openFiles)
  const sourceTabs: Record<string, Tab[]> = {}
  for (const worktreeId of worktreeIds) {
    const liveTabs = snapshot.unifiedTabsByWorktree[worktreeId]
    if (!liveTabs || placementTargets.has(worktreeId)) {
      return null
    }
    // Why: Host-mode tabs are session-only; drop them here as the full rebuild does.
    const kept = liveTabs.filter(
      (tab) =>
        !(isEditorTabContentType(tab.contentType) && files.get(tab.entityId)?.hostBrowse === true)
    )
    if (
      kept.some((tab) => {
        if (tab.contentType === 'browser') {
          return true
        }
        if (!isEditorTabContentType(tab.contentType)) {
          return false
        }
        const file = files.get(tab.entityId)
        return file !== undefined && file.worktreeId !== worktreeId
      })
    ) {
      return null
    }
    // Why: the session cache is keyed by array identity; keep it when nothing was dropped.
    sourceTabs[worktreeId] = kept.length === liveTabs.length ? liveTabs : kept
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
    if (!unifiedTabs || !Object.hasOwn(unifiedTabs, worktreeId)) {
      return null
    }
  }
  return data
}
