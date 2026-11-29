// A viewed teammate's workspace lives in this window's store only while it is on screen. Nothing of
// it is saved or relayed as this window's own: every session snapshot passes through here first.
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceSessionSnapshot } from './workspace-session'

/** Records keyed by workspace. */
const BY_WORKSPACE = [
  'tabsByWorktree',
  'activeTabIdByWorktree',
  'activeFileIdByWorktree',
  'activeTabTypeByWorktree',
  'browserTabsByWorktree',
  'activeBrowserTabIdByWorktree',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeGroupIdByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const satisfies readonly (keyof WorkspaceSessionSnapshot)[]

/** Records keyed by a terminal tab. */
const BY_TERMINAL_TAB = [
  'ptyIdsByTabId',
  'terminalLayoutsByTabId',
  'localOnlyScrollbackByTabId',
  'lastKnownRelayPtyIdByTabId',
  'pendingReconnectPtyIdByTabId',
  'deferredSshSessionIdsByTabId'
] as const satisfies readonly (keyof WorkspaceSessionSnapshot)[]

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

/** The snapshot with every viewed teammate workspace taken out; the same object when none is open. */
export function withoutTeammateViews<T extends WorkspaceSessionSnapshot>(snapshot: T): T {
  const views = Object.keys(snapshot.unifiedTabsByWorktree)
    .concat(Object.keys(snapshot.tabsByWorktree))
    .filter((key) => isPersonWorkspaceKey(key))
  if (
    views.length === 0 &&
    !snapshot.openFiles.some((file) => isPersonWorkspaceKey(file.worktreeId))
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
  next.editorDrafts = without(snapshot.editorDrafts, (id) => fileIds.has(id))
  next.markdownFrontmatterVisible = without(snapshot.markdownFrontmatterVisible, (id) =>
    fileIds.has(id)
  )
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
