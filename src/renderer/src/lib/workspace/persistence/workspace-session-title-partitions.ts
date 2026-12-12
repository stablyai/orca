import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'

const SEAM_TITLE_SCOPE_FIELDS = ['tabsByWorktree', 'unifiedTabsByWorktree'] as const
export const [TERMINAL_TITLE_SCOPE, UNIFIED_TITLE_SCOPE] = SEAM_TITLE_SCOPE_FIELDS

// A whole title save visits hosts that hold the tab's layout or reconnect information.
const SEAM_TERMINAL_TITLE_PARTITION_FIELDS = [
  TERMINAL_TITLE_SCOPE,
  'terminalLayoutsByTabId',
  'localOnlyScrollbackByTabId',
  'activeWorktreeIdsOnShutdown',
  'remoteSessionIdsByTabId'
] as const
const SEAM_UNIFIED_TITLE_PARTITION_FIELDS = [
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'activeGroupIdByWorktree'
] as const

export const TITLE_OUTPUT_FIELDS = new Set<string>([
  TERMINAL_TITLE_SCOPE,
  ...SEAM_UNIFIED_TITLE_PARTITION_FIELDS
])

export function titleWriteHosts(
  input: (typeof SEAM_TITLE_SCOPE_FIELDS)[number],
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> {
  const fields =
    input === TERMINAL_TITLE_SCOPE
      ? SEAM_TERMINAL_TITLE_PARTITION_FIELDS
      : SEAM_UNIFIED_TITLE_PARTITION_FIELDS
  return new Set(
    [...hostIds].filter((host) => {
      const slice = slices[host]
      return (
        host === LOCAL_EXECUTION_HOST_ID ||
        (slice && fields.some((field) => Object.hasOwn(slice, field)))
      )
    })
  )
}
