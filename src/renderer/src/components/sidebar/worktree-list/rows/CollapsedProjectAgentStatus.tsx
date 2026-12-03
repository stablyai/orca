import React, { useMemo } from 'react'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import type { HostScopedWorktreeKey } from '../../../../../../shared/worktree/host-qualified-identity'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import StatusIndicator from '../../workspace-card/surface/StatusIndicator'
import { lineageLaneStatus } from '../../workspace-card/surface/worktree-card-lineage-lane-status'
import { useLineageSlotSummary } from '../../workspace-card/slots/worktree-card-slot-rollup'
import { getWorktreeOptionId } from './option-dom'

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

function collapsedStatusId(rowKey: string): string {
  return `${getWorktreeOptionId(rowKey)}-agent-status`
}

/**
 * The project header's accessible name, plus a description naming the collapsed status text, so the
 * status is announced on keyboard focus even when the name carries a host. The status text sits
 * inside the header, so a collapsed header names itself explicitly; otherwise the status would be
 * read once in the name and again in the description.
 */
export function projectHeaderAriaProps(
  row: GroupHeaderRow,
  label: string,
  hostContext: { label: string } | undefined
): { 'aria-label'?: string; 'aria-describedby'?: string } {
  const describesStatus = row.collapsedWorktreeIdentities !== undefined
  return {
    'aria-label': hostContext
      ? `${label} — ${hostContext.label}`
      : describesStatus
        ? label
        : undefined,
    'aria-describedby': describesStatus ? collapsedStatusId(row.key) : undefined
  }
}

/**
 * The most urgent agent state (needs you, failed, working) among a collapsed project's workspaces (#27439).
 */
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
  return (
    <>
      <StatusIndicator status={status} aria-hidden data-collapsed-project-agent-status={status} />
      {/* Why: the glyph's meaning is only in this text, so keyboard focus on the header shows it. */}
      <span
        id={collapsedStatusId(row.key)}
        data-collapsed-project-agent-status-text=""
        className="sr-only shrink-0 whitespace-nowrap text-[11px] leading-4 font-normal text-muted-foreground group-focus-visible:not-sr-only"
      >
        {getWorktreeStatusLabel(status)}
      </span>
    </>
  )
}
