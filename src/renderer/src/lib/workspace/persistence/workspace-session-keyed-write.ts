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
import { TabStructureChange, type SessionFieldChangeScope } from './session-write-tab-changes'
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
  TERMINAL_LAYOUTS_KEYED_FIELD,
  UNIFIED_TAB_OUTPUT_FIELDS
} from './workspace-session-keyed-scopes'
import { buildTerminalSessionData } from './workspace-session'
import { buildActiveConnectionIdsAtShutdown } from './workspace-session-reconnect-targets'
import { isSecondaryAppWindow } from '../ownership/window-ownership-client'
import { buildKeyedTerminalLayoutEntries } from './main-owned-terminal-layout-keyed'
import {
  assignKeyedGlobalField,
  directWorktreeRecordOf,
  hasEditOpenFile,
  isBrowserWorkspaceStaged,
  isSafeGlobalFocusState
} from './workspace-session-keyed-globals'

export type WorkspaceSessionKeyedWrite = {
  fields?: WorkspaceSessionPatch
  entries?: WorkspaceSessionFieldEntries
  removals?: Record<string, string[]>
  /** Shutdown/reconnect fields rebuilt whole, as the whole patch derives them; split per host by the writer. */
  terminalPresence?: WorkspaceSessionPatch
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
  let presenceChanged = false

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
        if (!tabs && ORCA_LAYOUT_OWNER_IS_MAIN) {
          recordRemove(field, worktreeId)
          continue
        }
        // Scrollback pruning follows tab changes; leave tabs that carry scrollback to the whole path.
        if (
          !tabs ||
          (ORCA_LAYOUT_OWNER_IS_MAIN && tabs.some((tab) => hasScrollback(snapshot, tab.id)))
        ) {
          return null
        }
        sanitized[worktreeId] = sanitizeTabs(tabs)
      }
      presenceChanged ||= scope instanceof TabStructureChange
      sanitizedTabs = sanitized
      entries[field] = sanitized
      continue
    }
    if (field === TERMINAL_LAYOUTS_KEYED_FIELD) {
      const present = [...scope].filter((tabId) => {
        const has = Object.hasOwn(snapshot.terminalLayoutsByTabId, tabId)
        if (!has && ORCA_LAYOUT_OWNER_IS_MAIN) {
          recordRemove(field, tabId)
        }
        return has || !ORCA_LAYOUT_OWNER_IS_MAIN
      })
      const builtLayouts = buildKeyedTerminalLayoutEntries(snapshot, present)
      if (!builtLayouts) {
        return null
      }
      entries[field] = builtLayouts
      continue
    }
    if (field === PTY_IDS_BY_TAB_KEYED_FIELD || field === LAST_KNOWN_RELAY_PTY_KEYED_FIELD) {
      presenceChanged = true
      continue
    }
    if (field === SLEEPING_AGENTS_KEYED_FIELD) {
      if (isSecondaryAppWindow()) {
        continue
      }
      const records = snapshot.sleepingAgentSessionsByPaneKey ?? {}
      scope.forEach((key) =>
        Object.hasOwn(records, key) ? recordSet(field, key, records[key]) : recordRemove(field, key)
      )
      continue
    }
    if (
      field === UNIFIED_TITLE_SCOPE ||
      field === ACTIVE_GROUP_KEYED_FIELD ||
      field === GROUPS_BY_WORKTREE_KEYED_FIELD ||
      field === LAYOUT_BY_WORKTREE_KEYED_FIELD
    ) {
      unifiedWorktrees ??= new Set()
      scope.forEach((wt) => unifiedWorktrees!.add(wt))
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
    for (const [field, values] of Object.entries(unified)) {
      if (values && Object.keys(values).length > 0) {
        entries[field] = values
      }
    }
    // A workspace whose unified session went away loses its rows in all four fields.
    for (const worktreeId of unifiedWorktrees) {
      if (ORCA_LAYOUT_OWNER_IS_MAIN && !Object.hasOwn(unified.unifiedTabs ?? {}, worktreeId)) {
        UNIFIED_TAB_OUTPUT_FIELDS.forEach((field) => recordRemove(field, worktreeId))
      }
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
  return {
    ...(globalFields && Object.keys(globalFields).length > 0 ? { fields: globalFields } : {}),
    ...(Object.keys(entries).length > 0 ? { entries } : {}),
    ...(Object.keys(removals).length > 0 ? { removals } : {}),
    ...(presenceChanged ? { terminalPresence: buildTerminalPresence(snapshot) } : {})
  }
}

// Same derivation as the whole patch (buildWorkspaceSessionPatch) for tab and PTY changes.
function buildTerminalPresence(snapshot: WorkspaceSessionSnapshot): WorkspaceSessionPatch {
  const terminalSessionData = buildTerminalSessionData(snapshot)
  return withoutSecondaryDiscardedPatchFields({
    ...terminalSessionData,
    activeConnectionIdsAtShutdown: buildActiveConnectionIdsAtShutdown(
      snapshot,
      terminalSessionData.remoteSessionIdsByTabId ?? null
    )
  })
}

function hasScrollback(snapshot: WorkspaceSessionSnapshot, tabId: string): boolean {
  const layout = snapshot.terminalLayoutsByTabId[tabId]
  return Boolean(
    layout?.buffersByLeafId ||
    layout?.scrollbackRefsByLeafId ||
    (snapshot.localOnlyScrollbackByTabId &&
      Object.hasOwn(snapshot.localOnlyScrollbackByTabId, tabId))
  )
}
