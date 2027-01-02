import { TERMINAL_TITLE_SCOPE } from './workspace-session-title-partitions'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { SessionRelevantField, WorkspaceSessionSnapshot } from './workspace-session'
import type { WorkspaceSessionFieldEntries } from './workspace-session-acknowledged-entries'
import { withoutHostBrowseTabs } from './workspace-session-host-browse-tabs'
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
} from '#shared/workspace-session/workspace-session-state-types'
import {
  collectTeammateViewTabIds,
  isTeammateViewVisitKey
} from '#shared/workspace-session/strip-teammate-view-session-entries'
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

type EntryWriter = {
  set: (field: string, key: string, value: unknown) => void
  remove: (field: string, key: string) => void
}

/** Null when a worktree has no tab list: only a full write can say that. */
function sanitizedTabsOf(
  snapshot: WorkspaceSessionSnapshot,
  worktreeIds: ReadonlySet<string>
): WorkspaceSessionState['tabsByWorktree'] | null {
  const sanitized: WorkspaceSessionState['tabsByWorktree'] = {}
  for (const worktreeId of worktreeIds) {
    const tabs = snapshot.tabsByWorktree[worktreeId]
    if (!tabs) {
      return null
    }
    sanitized[worktreeId] = sanitizeTabs(tabs)
  }
  return sanitized
}

/** Copies the changed keys of a record field as they are; false when it needs a full write. */
function copyWorktreeRecord(
  snapshot: WorkspaceSessionSnapshot,
  field: SessionRelevantField,
  keys: ReadonlySet<string>,
  entryWriter: EntryWriter
): boolean {
  const source = directWorktreeRecordOf(snapshot, field)
  if (!source) {
    return false
  }
  if (
    (field === LAST_VISITED_KEYED_FIELD || field === DEFAULT_TABS_APPLIED_KEYED_FIELD) &&
    Object.keys(source).length === 0
  ) {
    return false
  }
  for (const key of keys) {
    if (field === LAST_VISITED_KEYED_FIELD && isTeammateViewVisitKey(key)) {
      return false
    }
    if (!Object.hasOwn(source, key)) {
      entryWriter.remove(field, key)
    } else if (
      field === ACTIVE_BROWSER_TAB_KEYED_FIELD &&
      typeof source[key] === 'string' &&
      isUnsavedBrowserTab(snapshot, key, source[key])
    ) {
      entryWriter.set(field, key, null)
    } else {
      entryWriter.set(field, key, source[key])
    }
  }
  return true
}

function writeActiveTabTypes(
  snapshot: WorkspaceSessionSnapshot,
  worktreeIds: ReadonlySet<string>,
  entryWriter: EntryWriter
): void {
  for (const wt of worktreeIds) {
    if (!Object.hasOwn(snapshot.activeTabTypeByWorktree, wt)) {
      entryWriter.remove(ACTIVE_TAB_TYPE_KEYED_FIELD, wt)
      continue
    }
    const tabType = snapshot.activeTabTypeByWorktree[wt]!
    if (
      tabType === 'editor' &&
      !hasRestorableOpenFile(snapshot.openFiles, wt, snapshot.activeFileIdByWorktree[wt])
    ) {
      entryWriter.remove(ACTIVE_TAB_TYPE_KEYED_FIELD, wt)
    } else {
      entryWriter.set(ACTIVE_TAB_TYPE_KEYED_FIELD, wt, tabType)
    }
  }
}

export function buildWorkspaceSessionKeyedWrite(
  fullSnapshot: WorkspaceSessionSnapshot,
  scopes: ReadonlyMap<SessionRelevantField, SessionFieldChangeScope>,
  unifiedTabSessionCache: UnifiedTabSessionCache
): WorkspaceSessionKeyedWrite | null {
  const snapshot = withoutHostBrowseTabs(fullSnapshot)
  let globalFields: WorkspaceSessionPatch | undefined
  const entries: WorkspaceSessionFieldEntries = {}
  const removals: Record<string, string[]> = {}
  let unifiedWorktrees: Set<string> | null = null
  let activeTypeWorktrees: Set<string> | null = null
  let sanitizedTabs: WorkspaceSessionState['tabsByWorktree'] | undefined

  const entryWriter: EntryWriter = {
    set: (field, key, value) => {
      ;(entries[field] ??= {})[key] = value
    },
    remove: (field, key) => {
      ;(removals[field] ??= []).push(key)
    }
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
      const sanitized = sanitizedTabsOf(snapshot, scope)
      if (!sanitized) {
        return null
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
          entryWriter.set(field, wt, fileId)
        } else {
          entryWriter.remove(field, wt)
        }
      }
      continue
    }
    if (field === ACTIVE_TAB_TYPE_KEYED_FIELD) {
      activeTypeWorktrees ??= new Set()
      scope.forEach((wt) => activeTypeWorktrees!.add(wt))
      continue
    }
    if (!copyWorktreeRecord(snapshot, field, scope, entryWriter)) {
      return null
    }
  }

  if (activeTypeWorktrees) {
    writeActiveTabTypes(snapshot, activeTypeWorktrees, entryWriter)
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
  const sourceTabs: Record<string, Tab[]> = {}
  for (const worktreeId of worktreeIds) {
    const liveTabs = snapshot.unifiedTabsByWorktree[worktreeId]
    if (
      !liveTabs ||
      placementTargets.has(worktreeId) ||
      liveTabs.some((tab) => {
        if (tab.contentType === 'browser') {
          return true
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
    if (!unifiedTabs || !Object.hasOwn(unifiedTabs, worktreeId)) {
      return null
    }
  }
  return data
}
