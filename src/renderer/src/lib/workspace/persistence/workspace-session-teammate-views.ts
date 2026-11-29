// A viewed teammate's workspace lives in this window's store only while it is on screen. Nothing of
// it is saved or relayed as this window's own: every session snapshot passes through here first.
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceSessionSnapshot } from './workspace-session'

/** How a view's state sits in each saved field. A new session field fails to compile until it is
 *  classified here: `by-workspace` and `by-terminal-tab` records drop the view's keys, `own` fields
 *  never hold a view, and `filtered` fields are handled one by one below. */
const FIELD_ROLES = {
  activeRepoId: 'own',
  activeWorkspaceKey: 'own',
  activeWorkspaceExecutionHostId: 'own',
  activeWorktreeId: 'own',
  activeTabId: 'filtered',
  tabsByWorktree: 'by-workspace',
  ptyIdsByTabId: 'by-terminal-tab',
  terminalLayoutsByTabId: 'by-terminal-tab',
  localOnlyScrollbackByTabId: 'by-terminal-tab',
  activeTabIdByWorktree: 'by-workspace',
  openFiles: 'filtered',
  // Saved only for files in `openFiles`, which drops the view's.
  editorDrafts: 'own',
  markdownFrontmatterVisible: 'own',
  activeFileIdByWorktree: 'by-workspace',
  activeTabTypeByWorktree: 'by-workspace',
  browserTabsByWorktree: 'by-workspace',
  browserPagesByWorkspace: 'filtered',
  browserAnnotationsByPageId: 'filtered',
  activeBrowserTabIdByWorktree: 'by-workspace',
  // A viewed page is a row placed on their computer: it never navigates here.
  browserUrlHistory: 'own',
  workspaceDocHistory: 'filtered',
  remoteBrowserPageHandlesByPageId: 'filtered',
  unifiedTabsByWorktree: 'by-workspace',
  groupsByWorktree: 'by-workspace',
  layoutByWorktree: 'by-workspace',
  activeGroupIdByWorktree: 'by-workspace',
  sshConnectionStates: 'own',
  repos: 'own',
  worktreesByRepo: 'own',
  lastKnownRelayPtyIdByTabId: 'by-terminal-tab',
  lastVisitedAtByWorktreeId: 'by-workspace',
  defaultTerminalTabsAppliedByWorktreeId: 'by-workspace',
  sleepingAgentSessionsByPaneKey: 'filtered',
  clientHostedBrowserCloseIntentsByEnvironment: 'filtered',
  pairedTerminalTabCloseIntentsByEnvironment: 'filtered',
  pendingReconnectPtyIdByTabId: 'by-terminal-tab',
  deferredSshSessionIdsByTabId: 'by-terminal-tab',
  strandedEditorDrafts: 'by-workspace'
} as const satisfies Record<
  keyof WorkspaceSessionSnapshot,
  'own' | 'by-workspace' | 'by-terminal-tab' | 'filtered'
>

export const TEAMMATE_VIEW_SESSION_FIELDS = Object.keys(FIELD_ROLES)

type FieldRoles = typeof FIELD_ROLES
type FieldsWith<Role> = {
  [Field in keyof FieldRoles]: FieldRoles[Field] extends Role ? Field : never
}[keyof FieldRoles]

function isSessionField(field: string): field is keyof FieldRoles {
  return Object.hasOwn(FIELD_ROLES, field)
}

function fieldsWithRole<Role extends 'by-workspace' | 'by-terminal-tab'>(
  role: Role
): FieldsWith<Role>[] {
  return Object.keys(FIELD_ROLES).filter(
    (field): field is FieldsWith<Role> => isSessionField(field) && FIELD_ROLES[field] === role
  )
}

const BY_WORKSPACE = fieldsWithRole('by-workspace')
const BY_TERMINAL_TAB = fieldsWithRole('by-terminal-tab')

/** The projection keys its ledgers for a view by this owner name (teammate-view-mirror.ts). */
const VIEW_OWNER_PREFIX = 'teammate-view:'

function without<T>(
  record: Readonly<Record<string, T>> | undefined,
  drop: (key: string) => boolean
): Readonly<Record<string, T>> | undefined {
  if (!record || !Object.keys(record).some(drop)) {
    return record
  }
  return Object.fromEntries(Object.entries(record).filter(([key]) => !drop(key)))
}

function isViewedDoc(entry: { docLocation: { worktreeId: string } }): boolean {
  return isPersonWorkspaceKey(entry.docLocation.worktreeId)
}

/** The snapshot with every viewed teammate workspace taken out; the same object when none is open. */
export function withoutTeammateViews<T extends WorkspaceSessionSnapshot>(snapshot: T): T {
  const views = Object.keys(snapshot.unifiedTabsByWorktree)
    .concat(Object.keys(snapshot.tabsByWorktree))
    .filter((key) => isPersonWorkspaceKey(key))
  if (
    views.length === 0 &&
    !snapshot.openFiles.some((file) => isPersonWorkspaceKey(file.worktreeId)) &&
    !snapshot.workspaceDocHistory?.some(isViewedDoc)
  ) {
    return snapshot
  }
  const terminalTabIds = new Set(
    views.flatMap((view) => (snapshot.tabsByWorktree[view] ?? []).map((tab) => tab.id))
  )
  const browserWorkspaceIds = new Set(
    views.flatMap((view) => (snapshot.browserTabsByWorktree[view] ?? []).map((tab) => tab.id))
  )
  const pageIds = new Set(
    [...browserWorkspaceIds].flatMap((id) =>
      (snapshot.browserPagesByWorkspace[id] ?? []).map((page) => page.id)
    )
  )
  const fileIds = new Set(
    snapshot.openFiles
      .filter((file) => isPersonWorkspaceKey(file.worktreeId))
      .map((file) => file.id)
  )
  const viewTabIds = new Set([
    ...terminalTabIds,
    ...views.flatMap((view) => (snapshot.unifiedTabsByWorktree[view] ?? []).map((tab) => tab.id))
  ])
  const next: Record<string, unknown> = { ...snapshot }
  // A tab picked in a view is no tab of this window's: its own Home's pick stands.
  if (snapshot.activeTabId && viewTabIds.has(snapshot.activeTabId)) {
    next.activeTabId = snapshot.activeWorktreeId
      ? (snapshot.activeTabIdByWorktree[snapshot.activeWorktreeId] ?? null)
      : null
  }
  for (const field of BY_WORKSPACE) {
    next[field] = without<unknown>(snapshot[field], isPersonWorkspaceKey)
  }
  for (const field of BY_TERMINAL_TAB) {
    next[field] = without<unknown>(snapshot[field], (id) => terminalTabIds.has(id))
  }
  next.browserPagesByWorkspace = without(snapshot.browserPagesByWorkspace, (id) =>
    browserWorkspaceIds.has(id)
  )
  next.remoteBrowserPageHandlesByPageId = without(snapshot.remoteBrowserPageHandlesByPageId, (id) =>
    pageIds.has(id)
  )
  next.browserAnnotationsByPageId = without(snapshot.browserAnnotationsByPageId, (id) =>
    pageIds.has(id)
  )
  next.openFiles = snapshot.openFiles.filter((file) => !fileIds.has(file.id))
  next.workspaceDocHistory = snapshot.workspaceDocHistory?.filter((entry) => !isViewedDoc(entry))
  next.sleepingAgentSessionsByPaneKey = without(
    snapshot.sleepingAgentSessionsByPaneKey,
    (paneKey) => terminalTabIds.has(paneKey.split(':')[0] ?? '')
  )
  next.clientHostedBrowserCloseIntentsByEnvironment = without(
    snapshot.clientHostedBrowserCloseIntentsByEnvironment,
    (owner) => owner.startsWith(VIEW_OWNER_PREFIX)
  )
  next.pairedTerminalTabCloseIntentsByEnvironment = without(
    snapshot.pairedTerminalTabCloseIntentsByEnvironment,
    (owner) => owner.startsWith(VIEW_OWNER_PREFIX)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `next` is the snapshot with only its listed records narrowed to subsets of themselves.
  return next as T
}
