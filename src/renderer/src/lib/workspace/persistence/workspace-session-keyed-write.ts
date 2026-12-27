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
import type { SessionFieldChangeScope } from './session-write-tab-changes'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  collectTeammateViewTabIds,
  isTeammateViewVisitKey
} from '../../../../../shared/workspace-session/strip-teammate-view-session-entries'
import { withoutSecondaryDiscardedPatchFields } from './secondary-window-session-patch'
import {
  ACTIVE_BROWSER_TAB_KEYED_FIELD,
  ACTIVE_FILE_ID_KEYED_FIELD,
  ACTIVE_TAB_TYPE_KEYED_FIELD,
  DEFAULT_TABS_APPLIED_KEYED_FIELD,
  GLOBAL_KEYED_SESSION_FIELDS,
  isUnifiedTabSessionInput,
  LAST_VISITED_KEYED_FIELD,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import { buildKeyedTerminalLayoutEntries } from './main-owned-terminal-layout-keyed'
import {
  assignKeyedGlobalField,
  directWorktreeRecordOf,
  hasRestorableOpenFile,
  isUnsavedBrowserTab,
  isSafeGlobalFocusState
} from './workspace-session-keyed-globals'

export type WorkspaceSessionKeyedWrite = {
  fields?: WorkspaceSessionPatch
  entries?: WorkspaceSessionFieldEntries
  removals?: Record<string, string[]>
}

export function buildWorkspaceSessionKeyedWrite(
  snapshot: WorkspaceSessionSnapshot,
  scopes: ReadonlyMap<SessionRelevantField, SessionFieldChangeScope>,
  unifiedTabSessionCache: UnifiedTabSessionCache
): WorkspaceSessionKeyedWrite | null {
  let globalFields: WorkspaceSessionPatch | undefined
  const entries: WorkspaceSessionFieldEntries = {}
  const removals: Record<string, string[]> = {}
  let unifiedWorktrees: Set<string> | null = null
  let activeTypeWorktrees: Set<string> | null = null
  let sanitizedTabs: WorkspaceSessionState['tabsByWorktree'] | undefined

  const recordSet = (field: string, key: string, value: unknown): void => {
    ;(entries[field] ??= {})[key] = value
  }
  const recordRemove = (field: string, key: string): void => {
    ;(removals[field] ??= []).push(key)
  }

  for (const [field, scope] of scopes) {
    if (scope === 'global') {
      if (!GLOBAL_KEYED_SESSION_FIELDS.has(field)) {
        return null
      }
      globalFields ??= {}
      assignKeyedGlobalField(snapshot, field, globalFields)
      continue
    }
    if (field === TERMINAL_TITLE_SCOPE) {
      const sanitized: WorkspaceSessionState['tabsByWorktree'] = {}
      for (const worktreeId of scope) {
        const tabs = snapshot.tabsByWorktree[worktreeId]
        if (!tabs) {
          return null
        }
        sanitized[worktreeId] = sanitizeTabs(tabs)
      }
      sanitizedTabs = sanitized
      entries[field] = sanitized
      continue
    }
    if (field === TERMINAL_LAYOUTS_KEYED_FIELD) {
      const builtLayouts = buildKeyedTerminalLayoutEntries(snapshot, scope)
      if (!builtLayouts) {
        return null
      }
      entries[field] = builtLayouts
      continue
    }
    if (isUnifiedTabSessionInput(field)) {
      unifiedWorktrees ??= new Set()
      scope.forEach((wt) => unifiedWorktrees!.add(wt))
      continue
    }
    if (field === ACTIVE_FILE_ID_KEYED_FIELD) {
      activeTypeWorktrees ??= new Set()
      for (const wt of scope) {
        activeTypeWorktrees.add(wt)
        const fileId = snapshot.activeFileIdByWorktree[wt]
        if (fileId && hasRestorableOpenFile(snapshot.openFiles, wt, fileId)) {
          recordSet(field, wt, fileId)
        } else {
          recordRemove(field, wt)
        }
      }
      continue
    }
    if (field === ACTIVE_TAB_TYPE_KEYED_FIELD) {
      activeTypeWorktrees ??= new Set()
      scope.forEach((wt) => activeTypeWorktrees!.add(wt))
      continue
    }
    const source = directWorktreeRecordOf(snapshot, field)
    if (!source) {
      return null
    }
    if (
      (field === LAST_VISITED_KEYED_FIELD || field === DEFAULT_TABS_APPLIED_KEYED_FIELD) &&
      Object.keys(source).length === 0
    ) {
      return null
    }
    for (const key of scope) {
      if (field === LAST_VISITED_KEYED_FIELD && isTeammateViewVisitKey(key)) {
        return null
      }
      if (!Object.hasOwn(source, key)) {
        recordRemove(field, key)
      } else if (
        field === ACTIVE_BROWSER_TAB_KEYED_FIELD &&
        typeof source[key] === 'string' &&
        isUnsavedBrowserTab(snapshot, key, source[key])
      ) {
        recordSet(field, key, null)
      } else {
        recordSet(field, key, source[key])
      }
    }
  }

  if (activeTypeWorktrees) {
    for (const wt of activeTypeWorktrees) {
      if (!Object.hasOwn(snapshot.activeTabTypeByWorktree, wt)) {
        recordRemove(ACTIVE_TAB_TYPE_KEYED_FIELD, wt)
        continue
      }
      const tabType = snapshot.activeTabTypeByWorktree[wt]!
      if (
        tabType === 'editor' &&
        !hasRestorableOpenFile(snapshot.openFiles, wt, snapshot.activeFileIdByWorktree[wt])
      ) {
        recordRemove(ACTIVE_TAB_TYPE_KEYED_FIELD, wt)
      } else {
        recordSet(ACTIVE_TAB_TYPE_KEYED_FIELD, wt, tabType)
      }
    }
  }

  let unifiedData: PersistedUnifiedTabSessionData | undefined
  if (unifiedWorktrees) {
    const unified = buildPersistedUnifiedTabSessionEntries(
      snapshot,
      unifiedWorktrees,
      unifiedTabSessionCache
    )
    if (!unified) {
      return null
    }
    unifiedData = unified
    Object.assign(entries, unified)
  }

  if (globalFields) {
    if (!isSafeGlobalFocusState(snapshot, globalFields)) {
      return null
    }

    globalFields = withoutSecondaryDiscardedPatchFields(globalFields)
  }

  const teammateCheck: WorkspaceSessionPatch = { ...unifiedData }
  if (sanitizedTabs) {
    Reflect.set(teammateCheck, TERMINAL_TITLE_SCOPE, sanitizedTabs)
  }
  if (entries[TERMINAL_LAYOUTS_KEYED_FIELD]) {
    Reflect.set(teammateCheck, TERMINAL_LAYOUTS_KEYED_FIELD, entries[TERMINAL_LAYOUTS_KEYED_FIELD])
  }
  if (collectTeammateViewTabIds(teammateCheck).size > 0) {
    return null
  }
  return {
    ...(globalFields && Object.keys(globalFields).length > 0 ? { fields: globalFields } : {}),
    ...(Object.keys(entries).length > 0 ? { entries } : {}),
    ...(Object.keys(removals).length > 0 ? { removals } : {})
  }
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
            before.hostBrowse === file.hostBrowse &&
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
