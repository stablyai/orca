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

function collapsedHostDetailId(rowKey: string): string {
  return `${getWorktreeOptionId(rowKey)}-host-detail`
}

type HostContext = { label: string; detail: string }

/** The host tooltip's extra line, when it says more than the host label in the header's name. */
function projectHeaderHostDetail(hostContext: HostContext | undefined): string | undefined {
  return hostContext && hostContext.detail !== hostContext.label ? hostContext.detail : undefined
}

/**
 * The project header's accessible name, plus a description naming the collapsed status text, so the
 * status is announced on keyboard focus even when the name carries a host. The status text sits
 * inside the header, so a collapsed header names itself explicitly; otherwise the status would be
 * read once in the name and again in the description.
 * Why only set props: the host tooltip's trigger merges these over its own, and an undefined
 * description would erase the tooltip's. A collapsed header's own description replaces the
 * tooltip's, so it names the tooltip's host detail too.
 */
export function projectHeaderAriaProps(
  row: GroupHeaderRow,
  label: string,
  hostContext: HostContext | undefined
): { 'aria-label'?: string; 'aria-describedby'?: string } {
  const describesStatus = row.collapsedWorktreeIdentities !== undefined
  const name = hostContext ? `${label} — ${hostContext.label}` : describesStatus ? label : undefined
  const description = describesStatus
    ? [
        collapsedStatusId(row.key),
        ...(projectHeaderHostDetail(hostContext) ? [collapsedHostDetailId(row.key)] : [])
      ].join(' ')
    : undefined
  return {
    ...(name ? { 'aria-label': name } : {}),
    ...(description ? { 'aria-describedby': description } : {})
  }
}

/** The project header's role and focus stop, plus its accessible name and description. */
export function projectHeaderA11yProps(
  row: GroupHeaderRow,
  label: string,
  hostContext: HostContext | undefined,
  canToggle: boolean
): ReturnType<typeof projectHeaderAriaProps> & { role?: string; tabIndex?: number } {
  return {
    // Why: a header with nothing to toggle is not a button; `group` keeps its host label nameable.
    role: canToggle ? 'button' : hostContext ? 'group' : undefined,
    tabIndex: canToggle ? 0 : undefined,
    ...projectHeaderAriaProps(row, label, hostContext)
  }
}

/**
 * The most urgent agent state (needs you, failed, working) among a collapsed project's workspaces (#27439).
 */
export function CollapsedProjectAgentStatus({
  row,
  hostContext
}: {
  row: GroupHeaderRow
  /** Its tooltip's extra line is read with the status, since the header's description replaces the tooltip's. */
  hostContext: HostContext | undefined
}): React.JSX.Element | null {
  // Expanded headers mount nothing, so they never subscribe to their workspaces' agent states.
  return row.collapsedWorktreeIdentities ? (
    <CollapsedStatus row={row} hostDetail={projectHeaderHostDetail(hostContext)} />
  ) : null
}

function CollapsedStatus({
  row,
  hostDetail
}: {
  row: GroupHeaderRow
  hostDetail: string | undefined
}): React.JSX.Element {
  const identities = useMemo(() => headerIdentities(row), [row])
  const { exceptions } = useLineageSlotSummary(identities, true)
  const status = lineageLaneStatus(exceptions)
  // The header's description names this span even while no agent needs attention.
  const hostDetailText = hostDetail ? (
    <span id={collapsedHostDetailId(row.key)} className="sr-only">
      {hostDetail}
    </span>
  ) : null
  if (!status) {
    // An empty status target keeps every id in the header's description pointing at an element.
    return (
      <>
        <span id={collapsedStatusId(row.key)} className="sr-only" />
        {hostDetailText}
      </>
    )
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
      {hostDetailText}
    </>
  )
}
