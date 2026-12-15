import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  TERMINAL_TITLE_SCOPE,
  TITLE_OUTPUT_FIELDS,
  UNIFIED_TITLE_SCOPE,
  titleWriteHosts
} from './workspace-session-title-partitions'

const SEAM_GLOBAL_KEYED_SESSION_FIELDS = [
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId',
  'activeTabId',
  'browserUrlHistory',
  'workspaceDocHistory',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
] as const

export const [
  ACTIVE_REPO_KEYED_FIELD,
  ACTIVE_WORKSPACE_KEYED_FIELD,
  ACTIVE_EXECUTION_HOST_KEYED_FIELD,
  ACTIVE_WORKTREE_KEYED_FIELD,
  ACTIVE_GLOBAL_TAB_KEYED_FIELD,
  BROWSER_HISTORY_KEYED_FIELD,
  WORKSPACE_DOC_HISTORY_KEYED_FIELD,
  BROWSER_CLOSE_INTENTS_KEYED_FIELD,
  TERMINAL_CLOSE_INTENTS_KEYED_FIELD
] = SEAM_GLOBAL_KEYED_SESSION_FIELDS

/** Global session fields routed directly to local (and non-local slices carrying entries in the same flush). */
export const GLOBAL_KEYED_SESSION_FIELDS: ReadonlySet<string> = new Set(
  SEAM_GLOBAL_KEYED_SESSION_FIELDS
)

const SEAM_DIRECT_WORKTREE_KEYED_FIELDS = [
  'lastVisitedAtByWorktreeId',
  'activeTabIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const

export const [
  LAST_VISITED_KEYED_FIELD,
  ACTIVE_TAB_KEYED_FIELD,
  ACTIVE_BROWSER_TAB_KEYED_FIELD,
  DEFAULT_TABS_APPLIED_KEYED_FIELD
] = SEAM_DIRECT_WORKTREE_KEYED_FIELDS

/** Worktree-keyed map fields written 1-to-1 with O(changed) `readRecordChanges` diffs. */
export const DIRECT_WORKTREE_KEYED_FIELDS: ReadonlySet<string> = new Set(
  SEAM_DIRECT_WORKTREE_KEYED_FIELDS
)

const SEAM_FILTERED_WORKTREE_KEYED_FIELDS = [
  'activeGroupIdByWorktree',
  'activeTabTypeByWorktree',
  'activeFileIdByWorktree'
] as const

export const [ACTIVE_GROUP_KEYED_FIELD, ACTIVE_TAB_TYPE_KEYED_FIELD, ACTIVE_FILE_ID_KEYED_FIELD] =
  SEAM_FILTERED_WORKTREE_KEYED_FIELDS

const SEAM_TAB_GROUP_KEYED_FIELDS = ['groupsByWorktree'] as const
export const [TAB_GROUPS_KEYED_FIELD] = SEAM_TAB_GROUP_KEYED_FIELDS

const SEAM_TERMINAL_LAYOUT_KEYED_FIELDS = ['terminalLayoutsByTabId'] as const

export const [TERMINAL_LAYOUTS_KEYED_FIELD] = SEAM_TERMINAL_LAYOUT_KEYED_FIELDS

export const KEYED_OUTPUT_FIELDS: ReadonlySet<string> = new Set([
  ...TITLE_OUTPUT_FIELDS,
  TERMINAL_LAYOUTS_KEYED_FIELD,
  ...GLOBAL_KEYED_SESSION_FIELDS,
  ...DIRECT_WORKTREE_KEYED_FIELDS,
  ...SEAM_FILTERED_WORKTREE_KEYED_FIELDS
])

export function isUnifiedTabSessionInput(input: string): boolean {
  return (
    input === UNIFIED_TITLE_SCOPE ||
    input === ACTIVE_GROUP_KEYED_FIELD ||
    input === TAB_GROUPS_KEYED_FIELD
  )
}

export function isKeyedSessionInput(input: string): boolean {
  return (
    input === TERMINAL_TITLE_SCOPE ||
    isUnifiedTabSessionInput(input) ||
    input === TERMINAL_LAYOUTS_KEYED_FIELD ||
    GLOBAL_KEYED_SESSION_FIELDS.has(input) ||
    DIRECT_WORKTREE_KEYED_FIELDS.has(input) ||
    input === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    input === ACTIVE_FILE_ID_KEYED_FIELD
  )
}

function hostsHoldingField(
  field: string,
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> {
  return new Set(
    [...hostIds].filter((host) => {
      const slice = slices[host]
      return host === LOCAL_EXECUTION_HOST_ID || (slice && Object.hasOwn(slice, field))
    })
  )
}

export function keyedWriteHosts(
  input: string,
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> | null {
  if (input === TERMINAL_TITLE_SCOPE) {
    return titleWriteHosts(input, hostIds, slices)
  }
  if (isUnifiedTabSessionInput(input)) {
    return titleWriteHosts(UNIFIED_TITLE_SCOPE, hostIds, slices)
  }
  if (GLOBAL_KEYED_SESSION_FIELDS.has(input) || input === LAST_VISITED_KEYED_FIELD) {
    return new Set(hostIds)
  }
  if (
    DIRECT_WORKTREE_KEYED_FIELDS.has(input) ||
    input === TERMINAL_LAYOUTS_KEYED_FIELD ||
    input === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    input === ACTIVE_FILE_ID_KEYED_FIELD
  ) {
    return hostsHoldingField(input, hostIds, slices)
  }
  return null
}
