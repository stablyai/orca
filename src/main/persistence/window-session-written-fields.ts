// Field-level classification and key-resolution helpers for window-session write scoping.

import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import {
  rowShareRef,
  worktreeShareRef
} from '../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../shared/workspace-session/workspace-session-host-field-ownership'

/**
 * What a field's keys name for the projection. `workspace-claim`: partition-ownership key presence
 * (only key additions/removals change `partitionHoldsWorktree`, so in-place value updates stay no-ops).
 * `none`: no loaded workspace or route claim reads it. `whole`: only a whole reload places it.
 */
export type KeyedBy =
  | 'workspace'
  | 'workspace-claim'
  | 'row'
  | 'pane'
  | 'closed-tab'
  | 'none'
  | 'whole'

const KEYED_BY = {
  activeRepoId: 'none',
  activeWorkspaceKey: 'none',
  activeWorkspaceExecutionHostId: 'none',
  activeWorktreeId: 'none',
  activeTabId: 'none',
  markdownFrontmatterVisible: 'none',
  tabsByWorktree: 'workspace',
  terminalLayoutsByTabId: 'row',
  localOnlyScrollbackByTabId: 'none',
  activeWorktreeIdsOnShutdown: 'none',
  openFilesByWorktree: 'workspace',
  activeFileIdByWorktree: 'workspace-claim',
  browserTabsByWorktree: 'workspace',
  browserPagesByWorkspace: 'none',
  activeBrowserTabIdByWorktree: 'workspace-claim',
  clientHostedBrowserPagesByWorktree: 'workspace-claim',
  clientHostedBrowserCloseIntentsByEnvironment: 'none',
  pairedTerminalTabCloseIntentsByEnvironment: 'none',
  activeTabTypeByWorktree: 'workspace-claim',
  browserUrlHistory: 'none',
  workspaceDocHistory: 'none',
  activeTabIdByWorktree: 'workspace-claim',
  unifiedTabs: 'workspace',
  tabGroups: 'workspace',
  tabGroupLayouts: 'workspace',
  // The Loader files a workspace's unplaced browser tabs into its active group.
  activeGroupIdByWorktree: 'workspace',
  activeConnectionIdsAtShutdown: 'none',
  // Main recomputes it for every row, and the Loader reads it to fold rows.
  remoteSessionIdsByTabId: 'whole',
  desktopRelayOwnerByTabId: 'none',
  desktopRelayAdoptionVersion: 'none',
  lastVisitedAtByWorktreeId: 'workspace-claim',
  tabListChangedAtByWorktree: 'workspace-claim',
  defaultTerminalTabsAppliedByWorktreeId: 'workspace-claim',
  sleepingAgentSessionsByPaneKey: 'pane',
  terminalPtyIncarnationsByPaneKey: 'pane',
  terminalTopologyRevisionByRepoId: 'none',
  terminalSurfaceTombstonesByPaneKey: 'whole',
  closedTerminalTabTombstonesByTabId: 'closed-tab',
  closedTerminalPanesByPaneKey: 'none',
  pendingParkedScrollbackByPaneKey: 'pane'
} as const satisfies Record<keyof WorkspaceSessionState, KeyedBy>

// Every field `partitionHoldsWorktree` inspects must report workspace additions/removals so scoped
// listeners cannot miss twin-repo route-claim changes.
type UnscopedWorktreeKeyedField = {
  [
    K in keyof WorkspaceSessionState
  ]-?: (typeof WORKSPACE_SESSION_FIELD_OWNERSHIP)[K] extends 'worktreeKeyed'
    ? (typeof KEYED_BY)[K] extends 'workspace' | 'workspace-claim'
      ? never
      : K
    : never
}[keyof WorkspaceSessionState]
const allWorktreeKeyedFieldsScoped: [UnscopedWorktreeKeyedField] extends [never] ? true : never =
  true
void allWorktreeKeyedFieldsScoped

const KEYED_BY_FIELD: Readonly<Record<string, KeyedBy>> = KEYED_BY

const WORKTREE_KEYED_FIELDS: readonly string[] = Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP)
  .filter(([, ownership]) => ownership === 'worktreeKeyed')
  .map(([field]) => field)

export function keyedBy(field: string): KeyedBy {
  return Object.hasOwn(KEYED_BY_FIELD, field) ? KEYED_BY_FIELD[field]! : 'whole'
}

export function recordOf(value: unknown, key: string): unknown {
  return isWorkspaceSessionRecord(value) ? value[key] : undefined
}

export function hasOwnRecordKey(value: unknown, key: string): boolean {
  return isWorkspaceSessionRecord(value) && Object.hasOwn(value, key)
}

export function hasExactWorktreeClaim(
  base: Readonly<Record<string, unknown>>,
  override: Readonly<Record<string, unknown>> | null,
  key: string
): boolean {
  for (const field of WORKTREE_KEYED_FIELDS) {
    const record = override && Object.hasOwn(override, field) ? override[field] : base[field]
    if (hasOwnRecordKey(record, key)) {
      return true
    }
  }
  return false
}

/** False when the key can only be placed by a whole reload. */
export function addKey(
  written: { workspaces: Set<string>; refs: Set<string> },
  kind: Exclude<KeyedBy, 'workspace-claim'>,
  key: string,
  values: readonly unknown[]
): boolean {
  switch (kind) {
    case 'workspace':
      written.workspaces.add(key)
      return true
    case 'row':
      written.refs.add(rowShareRef(key))
      return true
    case 'pane': {
      const pane = parsePaneKey(key)
      if (pane) {
        written.refs.add(rowShareRef(pane.tabId))
      }
      return pane !== null
    }
    case 'closed-tab':
      for (const value of values) {
        const worktreeId = recordOf(value, 'worktreeId')
        if (typeof worktreeId === 'string') {
          written.refs.add(worktreeShareRef(worktreeId))
        }
      }
      return true
    case 'none':
      return true
    case 'whole':
      return false
  }
}
