import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'

export const TITLE_OUTPUT_FIELDS = new Set([
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree'
])
// The whole title-save path also visits hosts that hold the tab's layout or reconnect information.
const TITLE_PARTITION_FIELDS = {
  tabsByWorktree: [
    'tabsByWorktree',
    'terminalLayoutsByTabId',
    'localOnlyScrollbackByTabId',
    'activeWorktreeIdsOnShutdown',
    'remoteSessionIdsByTabId'
  ],
  unifiedTabsByWorktree: ['unifiedTabs', 'tabGroups', 'tabGroupLayouts', 'activeGroupIdByWorktree']
} as const

export function titleWriteHosts(
  input: keyof typeof TITLE_PARTITION_FIELDS,
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> {
  return new Set(
    [...hostIds].filter((host) => {
      const slice = slices[host]
      return (
        host === LOCAL_EXECUTION_HOST_ID ||
        (slice && TITLE_PARTITION_FIELDS[input].some((field) => Object.hasOwn(slice, field)))
      )
    })
  )
}
