// A window only ever views a teammate's workspace; it never saves one. Every window write and the
// local load pass here, so the rule holds whatever an older or buggy renderer sends.
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import {
  isTeammateViewHostId,
  isTeammateViewOwner
} from '#shared/workspace/identity/teammate-view-owner-name'
import { isTeammateHomesSessionPartition } from '#shared/workspace-session/teammate-homes-session-partition'
import {
  sessionEntryWorkspaceId,
  type SessionEntryOwnerIndex
} from '#shared/workspace-session/workspace-session-entry-workspace'
import {
  SESSION_FOCUS_FIELDS,
  WORKSPACE_SESSION_FIELD_OWNERSHIP
} from '#shared/workspace-session/workspace-session-host-field-ownership'
import {
  buildWorktreeIdByFileId,
  buildWorktreeIdByTabId,
  isWorkspaceSessionRecord
} from '#shared/workspace-session/workspace-session-host-records'
import {
  collectTeammateViewTabIds,
  hasTeammateViewFocus,
  stripTeammateViewSessionTabs
} from '#shared/workspace-session/strip-teammate-view-session-entries'
import type { WorkspaceSessionEntriesPatch } from '#shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WindowViewRecord } from '#shared/workspace-layout/persistence/window-view-record'
import type { Store } from './loading-store/store'
import {
  closeIntentHasTeammateOwner,
  entryChangesForField,
  hasAnyPersonFiles,
  hasAnyPersonTabs,
  hasAnyTeammateViewTabSource,
  isFieldGuaranteedCleanOfTeammates
} from './window-session-teammate-cache'

// The beforeunload checkpoint must apply the same pending history removals as session saves.
export const checkpointHistoryFilters = new WeakMap<
  Store,
  (state: WorkspaceSessionState, windowKey: string) => WorkspaceSessionState
>()

const CLOSE_INTENT_FIELDS = [
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

const OWNERSHIP_BY_FIELD = new Map(Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP))
const EMPTY_STRING_MAP: ReadonlyMap<string, string> = new Map()
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

function saveTouchesTabFields(save: Partial<WorkspaceSessionState>): boolean {
  return (
    save.tabsByWorktree !== undefined ||
    save.unifiedTabs !== undefined ||
    save.tabGroups !== undefined ||
    save.activeTabIdByWorktree !== undefined ||
    save.terminalLayoutsByTabId !== undefined ||
    save.activeTabId !== undefined ||
    hasTeammateViewFocus(save)
  )
}

/** The teammates' partition and any teammate-view host partition take no window write. */
export function refusesWindowWrites(hostId: string | null | undefined): boolean {
  return isTeammateHomesSessionPartition(hostId) || isTeammateViewHostId(hostId)
}

function isViewTabId(
  tabId: string | null | undefined,
  worktreeIdByTabId: ReadonlyMap<string, string>,
  leakedTabIds: ReadonlySet<string>
): boolean {
  return (
    typeof tabId === 'string' &&
    (isPersonWorkspaceKey(worktreeIdByTabId.get(tabId)) || leakedTabIds.has(tabId))
  )
}

/** The focus a save that names a view keeps: the stored one, else the view's Home (or null). */
function ownFocus(
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  worktreeIdByTabId: ReadonlyMap<string, string>,
  leakedTabIds: ReadonlySet<string>
): Pick<WorkspaceSessionState, (typeof SESSION_FOCUS_FIELDS)[number]> {
  if (stored && !hasTeammateViewFocus(stored)) {
    const activeTabId = isViewTabId(stored.activeTabId, worktreeIdByTabId, leakedTabIds)
      ? null
      : (stored.activeTabId ?? null)
    return {
      activeRepoId: stored.activeRepoId ?? null,
      activeWorktreeId: stored.activeWorktreeId ?? null,
      activeWorkspaceKey: stored.activeWorkspaceKey ?? null,
      activeWorkspaceExecutionHostId: stored.activeWorkspaceExecutionHostId ?? null,
      activeTabId
    }
  }
  const view = [save.activeWorktreeId, save.activeWorkspaceKey].find(isPersonWorkspaceKey)
  const home = view ? homeOfPersonWorkspace(view) : null
  const homeTabId = (home && save.activeTabIdByWorktree?.[home]) ?? null
  return {
    activeRepoId: null,
    activeWorktreeId: home,
    activeWorkspaceKey: home,
    activeWorkspaceExecutionHostId: home ? LOCAL_EXECUTION_HOST_ID : null,
    activeTabId: isViewTabId(homeTabId, worktreeIdByTabId, leakedTabIds) ? null : homeTabId
  }
}

function withoutKeys(value: unknown, drop: (key: string, entry: unknown) => boolean): unknown {
  if (!isWorkspaceSessionRecord(value) || !Object.entries(value).some(([k, e]) => drop(k, e))) {
    return value
  }
  return Object.fromEntries(Object.entries(value).filter(([k, e]) => !drop(k, e)))
}

/** The window's save for `hostId`, or null for a partition no window writes. */
export function windowSessionWrite<T extends Partial<WorkspaceSessionState>>(
  hostId: string | null | undefined,
  save: T,
  stored?: Partial<WorkspaceSessionState>,
  entries?: WorkspaceSessionEntriesPatch
): T | null {
  return refusesWindowWrites(hostId) ? null : withoutTeammateWorkspaces(save, stored, entries)
}

function createLazyOwnerIndex(
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  entries: WorkspaceSessionEntriesPatch | undefined
): SessionEntryOwnerIndex {
  let tabIdIndex: ReadonlyMap<string, string> | null = null
  let fileIdIndex: ReadonlyMap<string, string> | null = null
  return {
    get worktreeIdByTabId() {
      // Unified tabs and open files take their owner from the row, even under a mismatched map key.
      tabIdIndex ??= hasAnyPersonTabs(save, stored, entries)
        ? buildWorktreeIdByTabId({
            tabsByWorktree: { ...stored?.tabsByWorktree, ...save.tabsByWorktree },
            unifiedTabs: { ...stored?.unifiedTabs, ...save.unifiedTabs }
          })
        : EMPTY_STRING_MAP
      return tabIdIndex
    },
    get worktreeIdByFileId() {
      fileIdIndex ??= hasAnyPersonFiles(save, stored, entries)
        ? buildWorktreeIdByFileId({
            openFilesByWorktree: { ...stored?.openFilesByWorktree, ...save.openFilesByWorktree }
          })
        : EMPTY_STRING_MAP
      return fileIdIndex
    }
  }
}

/** The fields of `base` that held an entry of a teammate's workspace, without those entries. */
function withoutTeammateEntries(
  base: Partial<WorkspaceSessionState>,
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  entries: WorkspaceSessionEntriesPatch | undefined,
  index: SessionEntryOwnerIndex
): Record<string, unknown> {
  const storedFields: Record<string, unknown> | undefined = stored
  const saveFields: Record<string, unknown> = save
  const next: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(base)) {
    const ownership = OWNERSHIP_BY_FIELD.get(field)
    if (ownership === undefined || ownership === 'global' || ownership === 'hostPrivate') {
      continue
    }
    if (
      isFieldGuaranteedCleanOfTeammates(
        field,
        ownership,
        value,
        saveFields,
        storedFields,
        entries,
        index
      )
    ) {
      continue
    }
    const ofView = (key: string, entry: unknown): boolean =>
      isPersonWorkspaceKey(sessionEntryWorkspaceId(ownership, key, entry, index))
    if (ownership === 'worktreeArray') {
      if (Array.isArray(value) && value.some((id) => ofView(String(id), undefined))) {
        next[field] = value.filter((id) => !ofView(String(id), undefined))
      }
      continue
    }
    const kept = withoutKeys(value, ofView)
    if (kept !== value) {
      next[field] = kept
    }
  }
  return next
}

/** The tab to focus when the save's own active tab belongs to a view. */
function ownActiveTabId(
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  isViewTab: (tabId: string | null | undefined) => boolean
): string | null {
  const worktreeId = Object.hasOwn(save, 'activeWorktreeId')
    ? save.activeWorktreeId
    : stored && !hasTeammateViewFocus(stored)
      ? stored.activeWorktreeId
      : null
  const storedFallback =
    stored &&
    !hasTeammateViewFocus(stored) &&
    (!Object.hasOwn(save, 'activeWorktreeId') || save.activeWorktreeId === stored.activeWorktreeId)
      ? stored.activeTabId
      : null
  const candidate =
    (worktreeId &&
      (save.activeTabIdByWorktree?.[worktreeId] ?? stored?.activeTabIdByWorktree?.[worktreeId])) ??
    storedFallback ??
    null
  return isViewTab(candidate) ? null : candidate
}

/** `save` with every entry of a teammate's workspace, and of the owner's view of one, taken out.
 *  The same object when none is present, so an owner who never views saves exactly what they sent.
 *  `stored` gives the focus a save naming a view keeps, and the rows a partial save's entries name.
 *  When `entries` is supplied, `save` was built from `stored` via `applyWorkspaceSessionEntriesPatch`. */
export function withoutTeammateWorkspaces<T extends Partial<WorkspaceSessionState>>(
  save: T,
  stored?: Partial<WorkspaceSessionState>,
  entries?: WorkspaceSessionEntriesPatch
): T {
  const index = createLazyOwnerIndex(save, stored, entries)
  const leakedTabIds =
    saveTouchesTabFields(save) && hasAnyTeammateViewTabSource(save, stored, entries)
      ? collectTeammateViewTabIds(save, stored)
      : EMPTY_STRING_SET
  const base = stripTeammateViewSessionTabs(save, leakedTabIds)
  const next = withoutTeammateEntries(base, save, stored, entries, index)
  if (hasTeammateViewFocus(base)) {
    const own = ownFocus(base, stored, index.worktreeIdByTabId, leakedTabIds)
    for (const field of SESSION_FOCUS_FIELDS) {
      if (Object.hasOwn(base, field)) {
        next[field] = own[field]
      }
    }
  } else if (
    typeof base.activeTabId === 'string' &&
    isViewTabId(base.activeTabId, index.worktreeIdByTabId, leakedTabIds)
  ) {
    next.activeTabId = ownActiveTabId(base, stored, (tabId) =>
      isViewTabId(tabId, index.worktreeIdByTabId, leakedTabIds)
    )
  }
  const docs = base.workspaceDocHistory
  if (docs?.some((entry) => isPersonWorkspaceKey(entry.docLocation.worktreeId))) {
    next.workspaceDocHistory = docs.filter(
      (entry) => !isPersonWorkspaceKey(entry.docLocation.worktreeId)
    )
  }
  for (const field of CLOSE_INTENT_FIELDS) {
    const value = base[field]
    if (
      !closeIntentHasTeammateOwner(
        value,
        stored?.[field],
        value === save[field] ? entryChangesForField(entries, field) : undefined
      )
    ) {
      continue
    }
    const kept = withoutKeys(value, isTeammateViewOwner)
    if (kept !== value) {
      next[field] = kept
    }
  }
  return Object.keys(next).length > 0 ? { ...base, ...next } : base
}

/** Strips teammate-view workspace keys from a window's main-owned layout view record. */
export function withoutTeammateWindowView(
  view: WindowViewRecord | undefined
): WindowViewRecord | undefined {
  if (!view) {
    return undefined
  }
  const hasTeammateMapKey = (map: Record<string, unknown> | undefined): boolean =>
    Boolean(map && Object.keys(map).some(isPersonWorkspaceKey))
  if (
    !view.workspaces.some(isPersonWorkspaceKey) &&
    !hasTeammateMapKey(view.groups) &&
    !hasTeammateMapKey(view.lastFocusedAt) &&
    !hasTeammateMapKey(view.editorDrafts) &&
    !hasTeammateMapKey(view.tabLabels) &&
    !hasTeammateMapKey(view.browserTabs)
  ) {
    return view
  }
  const dropWorkspaceKeys = <T>(
    map: Record<string, T> | undefined
  ): Record<string, T> | undefined =>
    map
      ? Object.fromEntries(Object.entries(map).filter(([key]) => !isPersonWorkspaceKey(key)))
      : undefined
  return {
    ...view,
    workspaces: view.workspaces.filter((key) => !isPersonWorkspaceKey(key)),
    ...(view.groups ? { groups: dropWorkspaceKeys(view.groups) } : {}),
    ...(view.lastFocusedAt ? { lastFocusedAt: dropWorkspaceKeys(view.lastFocusedAt) } : {}),
    ...(view.editorDrafts ? { editorDrafts: dropWorkspaceKeys(view.editorDrafts) } : {}),
    ...(view.tabLabels ? { tabLabels: dropWorkspaceKeys(view.tabLabels) } : {}),
    ...(view.browserTabs ? { browserTabs: dropWorkspaceKeys(view.browserTabs) } : {})
  }
}
