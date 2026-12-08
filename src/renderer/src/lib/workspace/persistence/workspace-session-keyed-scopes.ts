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

/** Global session fields routed directly to local (and non-local slices carrying entries in the same flush). */
export const GLOBAL_KEYED_SESSION_FIELDS: ReadonlySet<string> = new Set([
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId',
  'activeTabId',
  'browserUrlHistory',
  'workspaceDocHistory',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
])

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

export const ACTIVE_GROUP_KEYED_FIELD = 'activeGroupIdByWorktree'
export const ACTIVE_TAB_TYPE_KEYED_FIELD = 'activeTabTypeByWorktree'
export const ACTIVE_FILE_ID_KEYED_FIELD = 'activeFileIdByWorktree'

export const KEYED_OUTPUT_FIELDS: ReadonlySet<string> = new Set([
  ...TITLE_OUTPUT_FIELDS,
  ...GLOBAL_KEYED_SESSION_FIELDS,
  ...DIRECT_WORKTREE_KEYED_FIELDS,
  ACTIVE_GROUP_KEYED_FIELD,
  ACTIVE_TAB_TYPE_KEYED_FIELD,
  ACTIVE_FILE_ID_KEYED_FIELD
])

export function isKeyedSessionInput(input: string): boolean {
  return (
    input === TERMINAL_TITLE_SCOPE ||
    input === UNIFIED_TITLE_SCOPE ||
    GLOBAL_KEYED_SESSION_FIELDS.has(input) ||
    DIRECT_WORKTREE_KEYED_FIELDS.has(input) ||
    input === ACTIVE_GROUP_KEYED_FIELD ||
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
  if (input === TERMINAL_TITLE_SCOPE || input === UNIFIED_TITLE_SCOPE) {
    return titleWriteHosts(input, hostIds, slices)
  }
  if (input === ACTIVE_GROUP_KEYED_FIELD) {
    return titleWriteHosts(UNIFIED_TITLE_SCOPE, hostIds, slices)
  }
  if (GLOBAL_KEYED_SESSION_FIELDS.has(input)) {
    return new Set(hostIds)
  }
  if (input === 'lastVisitedAtByWorktreeId') {
    return new Set(hostIds)
  }
  if (
    DIRECT_WORKTREE_KEYED_FIELDS.has(input) ||
    input === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    input === ACTIVE_FILE_ID_KEYED_FIELD
  ) {
    return hostsHoldingField(input, hostIds, slices)
  }
  return null
}
