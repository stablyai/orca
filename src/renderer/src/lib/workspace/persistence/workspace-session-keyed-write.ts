import { TERMINAL_TITLE_SCOPE, UNIFIED_TITLE_SCOPE } from './workspace-session-title-partitions'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { SessionRelevantField, WorkspaceSessionSnapshot } from './workspace-session'
import type { WorkspaceSessionFieldEntries } from './workspace-session-acknowledged-entries'
import { sanitizeTabs } from './workspace-session-sanitized-tabs'
import type {
  PersistedUnifiedTabSessionData,
  UnifiedTabSessionCache
} from './workspace-session-unified-tabs'
import { buildPersistedUnifiedTabSessionEntries } from './workspace-session-keyed-unified-write'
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
  ACTIVE_GROUP_KEYED_FIELD,
  ACTIVE_TAB_TYPE_KEYED_FIELD,
  DEFAULT_TABS_APPLIED_KEYED_FIELD,
  GLOBAL_KEYED_SESSION_FIELDS,
  GROUPS_BY_WORKTREE_KEYED_FIELD,
  LAST_KNOWN_RELAY_PTY_KEYED_FIELD,
  LAST_VISITED_KEYED_FIELD,
  LAYOUT_BY_WORKTREE_KEYED_FIELD,
  PTY_IDS_BY_TAB_KEYED_FIELD,
  SLEEPING_AGENTS_KEYED_FIELD,
  TERMINAL_LAYOUTS_KEYED_FIELD
} from './workspace-session-keyed-scopes'
import {
  buildKeyedLocalOnlyScrollbackChanges,
  buildKeyedTerminalLayoutEntries
} from './main-owned-terminal-layout-keyed'
import {
  assignKeyedGlobalField,
  directWorktreeRecordOf,
  hasEditOpenFile,
  isBrowserWorkspaceStaged,
  isSafeGlobalFocusState
} from './workspace-session-keyed-globals'

export type KeyedTerminalPresenceScope = {
  tabsWorktrees?: ReadonlySet<string>
  tabIds?: ReadonlySet<string>
}

export type WorkspaceSessionKeyedWrite = {
  fields?: WorkspaceSessionPatch
  entries?: WorkspaceSessionFieldEntries
  removals?: Record<string, string[]>
  terminalPresence?: KeyedTerminalPresenceScope
  /** Full visit record, for hosts main holds no copy of. */
  lastVisitedSource?: Readonly<Record<string, number>>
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
  let terminalLayoutTabIds: Set<string> | null = null
  let localOnlyScrollbackTabIds: Set<string> | null = null
  let tabsWorktrees: Set<string> | null = null
  let presenceTabIds: Set<string> | null = null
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
      if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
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
      tabsWorktrees ??= new Set()
      const sanitized: WorkspaceSessionState['tabsByWorktree'] = {}
      const localOnly = snapshot.localOnlyScrollbackByTabId
      for (const worktreeId of scope) {
        tabsWorktrees.add(worktreeId)
        if (!Object.hasOwn(snapshot.tabsByWorktree, worktreeId)) {
          recordRemove(field, worktreeId)
          continue
        }
        const tabs = snapshot.tabsByWorktree[worktreeId]!
        sanitized[worktreeId] = sanitizeTabs(tabs)
        for (const tab of tabs) {
          const layout = snapshot.terminalLayoutsByTabId[tab.id]
          if (layout && (layout.buffersByLeafId || layout.scrollbackRefsByLeafId)) {
            terminalLayoutTabIds ??= new Set()
            terminalLayoutTabIds.add(tab.id)
          }
          if (localOnly && Object.hasOwn(localOnly, tab.id)) {
            localOnlyScrollbackTabIds ??= new Set()
            localOnlyScrollbackTabIds.add(tab.id)
          }
        }
      }
      if (Object.keys(sanitized).length > 0) {
        sanitizedTabs = sanitized
        entries[field] = sanitized
      }
      continue
    }
    if (field === TERMINAL_LAYOUTS_KEYED_FIELD) {
      terminalLayoutTabIds ??= new Set()
      scope.forEach((tabId) => terminalLayoutTabIds!.add(tabId))
      continue
    }
    if (
      field === UNIFIED_TITLE_SCOPE ||
      field === ACTIVE_GROUP_KEYED_FIELD ||
      (ORCA_LAYOUT_OWNER_IS_MAIN &&
        (field === GROUPS_BY_WORKTREE_KEYED_FIELD || field === LAYOUT_BY_WORKTREE_KEYED_FIELD))
    ) {
      unifiedWorktrees ??= new Set()
      scope.forEach((wt) => unifiedWorktrees!.add(wt))
      continue
    }
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      (field === PTY_IDS_BY_TAB_KEYED_FIELD || field === LAST_KNOWN_RELAY_PTY_KEYED_FIELD)
    ) {
      presenceTabIds ??= new Set()
      scope.forEach((tabId) => presenceTabIds!.add(tabId))
      continue
    }
    if (field === ACTIVE_FILE_ID_KEYED_FIELD) {
      activeTypeWorktrees ??= new Set()
      for (const wt of scope) {
        activeTypeWorktrees.add(wt)
        const fileId = snapshot.activeFileIdByWorktree[wt]
        if (fileId && hasEditOpenFile(snapshot.openFiles, wt, fileId)) {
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
    if (ORCA_LAYOUT_OWNER_IS_MAIN && field === SLEEPING_AGENTS_KEYED_FIELD) {
      const records = snapshot.sleepingAgentSessionsByPaneKey ?? {}
      for (const key of scope) {
        if (Object.hasOwn(records, key)) {
          recordSet(field, key, records[key])
        } else {
          recordRemove(field, key)
        }
      }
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
        isBrowserWorkspaceStaged(snapshot, source[key])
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
        !hasEditOpenFile(snapshot.openFiles, wt, snapshot.activeFileIdByWorktree[wt])
      ) {
        recordRemove(ACTIVE_TAB_TYPE_KEYED_FIELD, wt)
      } else {
        recordSet(ACTIVE_TAB_TYPE_KEYED_FIELD, wt, tabType)
      }
    }
  }

  const applyTabChanges = (
    field: string,
    changes: { entries: Record<string, unknown>; removals: readonly string[] }
  ): void => {
    if (Object.keys(changes.entries).length > 0) {
      entries[field] = changes.entries
    }
    changes.removals.forEach((tabId) => recordRemove(field, tabId))
  }
  if (terminalLayoutTabIds) {
    const builtLayouts = buildKeyedTerminalLayoutEntries(snapshot, terminalLayoutTabIds)
    if (!builtLayouts) {
      return null
    }
    applyTabChanges(TERMINAL_LAYOUTS_KEYED_FIELD, builtLayouts)
  }
  if (localOnlyScrollbackTabIds) {
    applyTabChanges(
      'localOnlyScrollbackByTabId',
      buildKeyedLocalOnlyScrollbackChanges(snapshot, localOnlyScrollbackTabIds)
    )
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
    unifiedData = unified.data
    for (const [field, values] of Object.entries(unified.data)) {
      if (values && Object.keys(values).length > 0) {
        entries[field] = values
      }
    }
    for (const [field, keys] of Object.entries(unified.removals)) {
      keys.forEach((key) => recordRemove(field, key))
    }
  }

  if (globalFields) {
    if (!isSafeGlobalFocusState(snapshot, globalFields)) {
      return null
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      globalFields = withoutSecondaryDiscardedPatchFields(globalFields)
    }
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
  const terminalPresence: KeyedTerminalPresenceScope = {
    ...(tabsWorktrees ? { tabsWorktrees } : {}),
    ...(presenceTabIds ? { tabIds: presenceTabIds } : {})
  }
  return {
    ...(globalFields && Object.keys(globalFields).length > 0 ? { fields: globalFields } : {}),
    ...(Object.keys(entries).length > 0 ? { entries } : {}),
    ...(Object.keys(removals).length > 0 ? { removals } : {}),
    ...(tabsWorktrees || presenceTabIds ? { terminalPresence } : {}),
    ...(ORCA_LAYOUT_OWNER_IS_MAIN && entries[LAST_VISITED_KEYED_FIELD]
      ? { lastVisitedSource: snapshot.lastVisitedAtByWorktreeId }
      : {})
  }
}
