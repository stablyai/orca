/** Adds the tabs of a workspace that stayed on the desktop at a move to the host's saved session. */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  editorTabShowsFile,
  sameEditorFile
} from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { SESSION_FOCUS_FIELDS } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { extractSessionOwnersForTransfer } from '../../../orca-profiles/project-transfer/profile-session-owner-transfer'
import { removeWorkspaceSessionOwner } from '../../restoring-sessions/session-owner-removal'
import { applyCommandToSession } from '../../terminal-topology/pane-admission/terminal-pane-admission'
import { prepareOrcadMigrationWorkspaceSession } from '../destination/orcad-destination-workspace-session'

/** The host's own tabs, focus and visit times always win; `sent` holds this workspace alone. */
export function withStayedTabs(
  host: WorkspaceSessionState,
  sent: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const incoming = extractSessionOwnersForTransfer(sent, {
    mapOwnerKey: (ownerKey) => (ownerKey === worktreeId ? ownerKey : null),
    mapWorktreeId: (id) => id
  })
  if (hasTabs(host, worktreeId)) {
    return withMissingFiles(host, incoming, worktreeId)
  }
  // An emptied workspace still has groups and selections, which would only name tabs that are gone.
  const cleared = removeWorkspaceSessionOwner(host, worktreeId) ?? host
  const { merged } = prepareOrcadMigrationWorkspaceSession(incoming, cleared)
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

/** Through the layout's own command, so its rules place each tab: at the end, moving no focus. */
function withMissingFiles(
  host: WorkspaceSessionState,
  incoming: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const held = host.openFilesByWorktree?.[worktreeId] ?? []
  let session = host
  for (const file of incoming.openFilesByWorktree?.[worktreeId] ?? []) {
    if (held.some((other) => sameEditorFile(other, file))) {
      continue
    }
    const tab = incoming.unifiedTabs?.[worktreeId]?.find(
      ({ contentType, entityId }) =>
        contentType === 'editor' && editorTabShowsFile(entityId, file, worktreeId)
    )
    const { value, session: next } = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'openEditorTab',
      workspace: worktreeId,
      contentType: 'editor',
      file,
      createdAt: tab?.createdAt
    })
    if (!value.ok) {
      throw new Error(`orcad_migration_stayed_tab_refused:${value.code}`)
    }
    session = next ?? session
  }
  return session
}
