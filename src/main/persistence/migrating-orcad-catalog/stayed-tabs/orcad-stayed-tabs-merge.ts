/** Adds the tabs of a workspace that stayed on the desktop at a move to the host's saved session. */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  editorTabShowsFile,
  sameEditorFile
} from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { OrcadStayedTabNotTaken } from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import { SESSION_FOCUS_FIELDS } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { extractSessionOwnersForTransfer } from '../../../orca-profiles/project-transfer/profile-session-owner-transfer'
import { applyCommandToSession } from '../../terminal-topology/pane-admission/terminal-pane-admission'
import { prepareOrcadMigrationWorkspaceSession } from '../destination/orcad-destination-workspace-session'

type StayedTabsMerge = { merged: WorkspaceSessionState; notTaken: OrcadStayedTabNotTaken[] }

/** What names a workspace's tabs. Empty once they are closed, but for groups and selections. */
const WORKSPACE_TAB_FIELDS = [
  'tabsByWorktree',
  'unifiedTabs',
  'openFilesByWorktree',
  'browserTabsByWorktree',
  'clientHostedBrowserPagesByWorktree',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree',
  'activeTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

/** The host's own tabs, focus and visit times always win; `sent` holds this workspace alone. */
export function withStayedTabs(
  host: WorkspaceSessionState,
  sent: WorkspaceSessionState,
  worktreeId: string
): StayedTabsMerge {
  const incoming = extractSessionOwnersForTransfer(sent, {
    mapOwnerKey: (ownerKey) => (ownerKey === worktreeId ? ownerKey : null),
    mapWorktreeId: (id) => id
  })
  if (hasTabs(host, worktreeId)) {
    return withMissingFiles(host, incoming, worktreeId)
  }
  const emptied = {
    ...host,
    ...Object.fromEntries(
      WORKSPACE_TAB_FIELDS.map((field) => [
        field,
        Object.fromEntries(Object.entries(host[field] ?? {}).filter(([key]) => key !== worktreeId))
      ])
    )
  }
  const { merged } = prepareOrcadMigrationWorkspaceSession(
    {
      ...incoming,
      lastVisitedAtByWorktreeId: {},
      markdownFrontmatterVisible: {
        ...incoming.markdownFrontmatterVisible,
        ...host.markdownFrontmatterVisible
      }
    },
    emptied
  )
  return {
    merged: {
      ...(merged ?? host),
      ...Object.fromEntries(SESSION_FOCUS_FIELDS.map((field) => [field, host[field] ?? null]))
    },
    notTaken: []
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

/** Its terminal and browser tabs, each once, whichever of the two models names them. */
function otherTabs(session: WorkspaceSessionState, worktreeId: string): OrcadStayedTabNotTaken[] {
  const unified = session.unifiedTabs?.[worktreeId] ?? []
  const idsOf = (kind: 'terminal' | 'browser', rows: readonly { id: string }[]): string[] => [
    ...new Set([
      ...rows.map(({ id }) => id),
      ...unified.filter((tab) => tab.contentType === kind).map(({ entityId }) => entityId)
    ])
  ]
  return [
    ...idsOf('terminal', session.tabsByWorktree[worktreeId] ?? []).map((id) => ({
      kind: 'terminal' as const,
      id,
      reason: 'has-own-tabs' as const
    })),
    ...idsOf('browser', session.browserTabsByWorktree?.[worktreeId] ?? []).map((id) => ({
      kind: 'browser' as const,
      id,
      reason: 'has-own-tabs' as const
    }))
  ]
}

/** Through the layout's own command, so its rules place each tab: at the end, moving no focus. */
function withMissingFiles(
  host: WorkspaceSessionState,
  incoming: WorkspaceSessionState,
  worktreeId: string
): StayedTabsMerge {
  const notTaken = otherTabs(incoming, worktreeId)
  const held = host.openFilesByWorktree?.[worktreeId] ?? []
  let session = host
  for (const file of incoming.openFilesByWorktree?.[worktreeId] ?? []) {
    if (held.some((other) => sameEditorFile(other, file))) {
      notTaken.push({ kind: 'file', id: file.filePath, reason: 'already-open' })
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
  return { merged: session, notTaken }
}
