import React, { useMemo } from 'react'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import type { HostScopedWorktreeKey } from '../../../../../../shared/worktree/host-qualified-identity'
import StatusIndicator from '../../workspace-card/surface/StatusIndicator'
import { lineageLaneStatus } from '../../workspace-card/surface/worktree-card-lineage-lane-status'
import { useLineageSlotSummary } from '../../workspace-card/slots/worktree-card-slot-rollup'

const NO_IDENTITIES: readonly HostScopedWorktreeKey[] = []

function headerIdentities(row: GroupHeaderRow): readonly HostScopedWorktreeKey[] {
  const byHost = row.collapsedWorktreeIdentities
  if (!byHost) {
    return NO_IDENTITIES
  }
  // A per-host copy of the header shows only that host's workspaces.
  if (row.hostId !== undefined) {
    return byHost.get(row.hostId) ?? NO_IDENTITIES
  }
  return [...byHost.values()].flat()
}

/** The most urgent agent state (needs you, failed, working) among a collapsed project's workspaces (#27439). */
export function CollapsedProjectAgentStatus({
  row
}: {
  row: GroupHeaderRow
}): React.JSX.Element | null {
  const identities = useMemo(() => headerIdentities(row), [row])
  const { exceptions } = useLineageSlotSummary(identities, true)
  const status = lineageLaneStatus(exceptions)
  if (!status) {
    return null
  }
  return <StatusIndicator status={status} data-collapsed-project-agent-status={status} />
}
