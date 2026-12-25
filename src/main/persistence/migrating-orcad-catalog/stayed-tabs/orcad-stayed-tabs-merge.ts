/** Adds the tabs of a workspace that stayed on the desktop at a move to the host's saved session. */
import { randomUUID } from 'node:crypto'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  editorTabShowsFile,
  sameEditorFile
} from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { SESSION_FOCUS_FIELDS } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { extractSessionOwnersForTransfer } from '../../../orca-profiles/project-transfer/profile-session-owner-transfer'
import { removeWorkspaceSessionOwner } from '../../restoring-sessions/session-owner-removal'
import { prepareOrcadMigrationWorkspaceSession } from '../destination/orcad-destination-workspace-session'

/** The host's own tabs, focus and visit times always win; `sent` holds this workspace alone. */
export function withStayedTabs(
  state: PersistedState,
  sent: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const host = state.workspaceSession
  const incoming = extractSessionOwnersForTransfer(sent, {
    mapOwnerKey: (ownerKey) => (ownerKey === worktreeId ? ownerKey : null),
    mapWorktreeId: (id) => id
  })
  if (hasTabs(host, worktreeId)) {
    return withMissingFiles(host, incoming, worktreeId)
  }
  // An emptied workspace still has groups and selections, which would only name tabs that are gone.
  const cleared = removeWorkspaceSessionOwner(host, worktreeId) ?? host
  const { merged } = prepareOrcadMigrationWorkspaceSession(incoming, {
    ...state,
    workspaceSession: cleared
  })
  return {
    ...(merged ?? host),
    ...Object.fromEntries(SESSION_FOCUS_FIELDS.map((field) => [field, host[field] ?? null])),
    lastVisitedAtByWorktreeId: host.lastVisitedAtByWorktreeId
  }
}

function hasTabs(session: WorkspaceSessionState, worktreeId: string): boolean {
  return [
    session.tabsByWorktree,
    session.unifiedTabs,
    session.openFilesByWorktree,
    session.browserTabsByWorktree,
    session.clientHostedBrowserPagesByWorktree
  ].some((byWorktree) => (byWorktree?.[worktreeId]?.length ?? 0) > 0)
}

function withMissingFiles(
  host: WorkspaceSessionState,
  incoming: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const held = host.openFilesByWorktree?.[worktreeId] ?? []
  const missing = (incoming.openFilesByWorktree?.[worktreeId] ?? []).filter(
    (file) => !held.some((other) => sameEditorFile(other, file))
  )
  if (missing.length === 0) {
    return host
  }
  const files = { ...host.openFilesByWorktree, [worktreeId]: [...held, ...missing] }
  const groups = host.tabGroups?.[worktreeId] ?? []
  const group =
    groups.find(({ id }) => id === host.activeGroupIdByWorktree?.[worktreeId]) ?? groups[0]
  if (!group) {
    return { ...host, openFilesByWorktree: files }
  }
  const hostTabs = host.unifiedTabs?.[worktreeId] ?? []
  const added = missing.flatMap((file) => {
    const tab = incoming.unifiedTabs?.[worktreeId]?.find(
      ({ contentType, entityId }) =>
        contentType === 'editor' && editorTabShowsFile(entityId, file, worktreeId)
    )
    return tab ? [tab] : []
  })
  const lastPlace = Math.max(-1, ...hostTabs.map(({ sortOrder }) => sortOrder))
  const placed = added.map(({ isPreview: _isPreview, ...tab }, index) => ({
    ...tab,
    id: randomUUID(),
    groupId: group.id,
    sortOrder: lastPlace + 1 + index
  }))
  return {
    ...host,
    openFilesByWorktree: files,
    unifiedTabs: { ...host.unifiedTabs, [worktreeId]: [...hostTabs, ...placed] },
    tabGroups: {
      ...host.tabGroups,
      [worktreeId]: groups.map((entry) =>
        entry === group ? { ...entry, tabOrder: [...entry.tabOrder, ...placed.map(tabId)] } : entry
      )
    }
  }
}

const tabId = (tab: Pick<Tab, 'id'>): string => tab.id
