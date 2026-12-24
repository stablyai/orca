import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { createLineageSlotReader, type WorkspaceSlot } from './worktree-card-slot-range'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  toLineageSlotRecord,
  fromLineageSlotRecord,
  mergeRecord,
  type LineageSlotRecord
} from './worktree-card-slot-summary'
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import type { WorkspaceActivityStampSlots } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../../../shared/worktree/host-qualified-identity'
import {
  isLineageRange,
  lineageIdentities,
  type WorktreeLineageSource
} from '../../../../../../shared/sidebar-list/worktree-lineage-range'
import {
  EMPTY_AGENT_ROWS,
  getSharedWorktreeAgentRowsSelector,
  worktreeAgentProjectionInputs,
  lineageFields,
  type LineageState
} from '../activity/worktree-agent-rows-projection'
import { selectAgentRowsUnread } from '../activity/worktree-card-agent-ack-inputs'
import { buildSlotAgentSignals } from './worktree-card-slot-agent-signals'
import { recordDisplayedPanes } from './worktree-card-slot-pane-index'
import { slotExceptionsFor, type SlotException } from './worktree-card-slot-signal'
import {
  slotTargetsFromAgentLines,
  workspaceUnreadTarget,
  type SlotTarget
} from './worktree-card-slot-targets'

function worktreeForIdentity(
  state: LineageState,
  identity: HostScopedWorktreeKey
): Worktree | undefined {
  return getIndexedWorktreesById(
    selectWorktreesByRepo(state),
    getWorktreeIdFromHostIdentity(identity)
  ).find((row) => getWorktreeHostIdentity(row) === identity)
}

const lineageSummaryFields = [
  ...lineageFields,
  'worktreeActivityStamps',
  'folderActivityStamps'
] as const
type LineageSummaryState = LineageState & WorkspaceActivityStampSlots
type LineageSlotTimes = Pick<WorkspaceSlot, 'record' | 'latestAt'>

const ownSlots = new Map<
  HostScopedWorktreeKey,
  {
    worktree: Worktree | undefined
    hostId: ExecutionHostId | null
    slot: WorkspaceSlot
    agents: DashboardAgentRow[]
    unread: boolean[]
  }
>()

function ownSlot(
  state: LineageState,
  identity: HostScopedWorktreeKey,
  fallback?: Worktree
): WorkspaceSlot {
  const cached = ownSlots.get(identity)
  const worktree = worktreeForIdentity(state, identity) ?? fallback ?? cached?.worktree
  const worktreeId = getWorktreeIdFromHostIdentity(identity)
  const hostId =
    getExecutionHostIdFromWorktreeHostIdentity(identity) ??
    getResolvedExecutionHostIdForWorktree(state, worktreeId)
  const agents = hostId
    ? getSharedWorktreeAgentRowsSelector(worktreeId, hostId)(state)
    : EMPTY_AGENT_ROWS
  const unread = selectAgentRowsUnread(state, agents)
  if (
    cached &&
    cached.worktree === worktree &&
    cached.hostId === hostId &&
    cached.agents === agents &&
    unread.length === cached.unread.length &&
    unread.every((value, index) => value === cached.unread[index])
  ) {
    // Refresh recency so the cap evicts least recently used, not oldest inserted.
    ownSlots.delete(identity)
    ownSlots.set(identity, cached)
    return cached.slot
  }
  // Invalidation finds this slot through the panes it was built from.
  recordDisplayedPanes(
    identity,
    agents.flatMap((agent) =>
      agent.activationPaneKey && agent.activationPaneKey !== agent.paneKey
        ? [agent.paneKey, agent.activationPaneKey]
        : [agent.paneKey]
    )
  )
  const signals = buildSlotAgentSignals(agents, unread)
  const targets = slotTargetsFromAgentLines(worktreeId, signals, hostId ?? undefined)
  if (worktree?.isUnread) {
    targets.push(
      workspaceUnreadTarget(worktree.id, worktree.lastActivityAt || null, hostId ?? undefined)
    )
  }
  const at = Math.max(
    worktree?.lastActivityAt ?? 0,
    ...agents.map((agent) => agent.entry.stateStartedAt)
  )
  const result = {
    targets,
    record: toLineageSlotRecord(slotExceptionsFor(targets)),
    latestAt: at > 0 ? at : null
  }
  ownSlots.delete(identity)
  ownSlots.set(identity, { worktree, hostId, slot: result, agents, unread })
  if (ownSlots.size > 2048) {
    ownSlots.delete(ownSlots.keys().next().value!)
  }
  return result
}

const { descendantSlots, descendantSlot } = createLineageSlotReader(ownSlot)

/** What the card shows as unread: its flag, or an agent result the user hasn't read. */
export function selectWorkspaceShowsUnread(state: LineageState, worktree: Worktree): boolean {
  return (
    worktree.isUnread ||
    ownSlot(state, getWorktreeHostIdentity(worktree), worktree).targets.some(
      (target) => target.kind === 'unread'
    )
  )
}

export function collectLineageSlotTargets(
  state: LineageSummaryState,
  source: WorktreeLineageSource
): SlotTarget[] {
  if (source.length === 0) {
    return []
  }
  const identities = [...lineageIdentities(source)]
  const slots = isLineageRange(source)
    ? descendantSlots(state, source.tree, source.index)
    : source.map((identity) => ownSlot(state, identity))
  return slots.flatMap((slot, index) => {
    const stamp = liveStamp(state, identities[index]!)
    return slot.targets.map((target) =>
      isWorkspaceUnread(target) && stamp > (target.at ?? 0) ? { ...target, at: stamp } : target
    )
  })
}

function isWorkspaceUnread(target: SlotTarget): boolean {
  return target.kind === 'unread' && target.paneKey === null
}

/** Cached slots hold record times; live stamps are laid over them so a stamp never re-projects a slot. */
function liveStamp(stamps: WorkspaceActivityStampSlots, identity: HostScopedWorktreeKey): number {
  return (
    stamps.worktreeActivityStamps.table.byKey.get(identity) ??
    stamps.folderActivityStamps.table.byKey.get(identity) ??
    0
  )
}

function withLiveStamps(
  state: LineageSummaryState,
  source: WorktreeLineageSource,
  slot: LineageSlotTimes
): LineageSlotTimes {
  let latestAt = slot.latestAt ?? 0
  let unreadAt = slot.record.unreadAt ?? 0
  for (const identity of lineageIdentities(source)) {
    const stamp = liveStamp(state, identity)
    latestAt = Math.max(latestAt, stamp)
    if (
      slot.record.unread &&
      stamp > unreadAt &&
      // The slot cache evicts, so it only answers for folders, which have no catalog row.
      (worktreeForIdentity(state, identity)?.isUnread ??
        ownSlots.get(identity)?.slot.targets.some(isWorkspaceUnread))
    ) {
      unreadAt = stamp
    }
  }
  return {
    record: { ...slot.record, unreadAt: unreadAt || null },
    latestAt: latestAt || null
  }
}

export function selectCollapsedLineageSlots(
  state: LineageSummaryState,
  source: WorktreeLineageSource
): LineageSlotRecord {
  return withLiveStamps(state, source, selectLineageSlot(state, source)).record
}

function selectLineageSlot(state: LineageState, source: WorktreeLineageSource): LineageSlotTimes {
  if (isLineageRange(source)) {
    return descendantSlot(state, source.tree, source.index)
  }
  const record = toLineageSlotRecord([])
  let latestAt = 0
  for (const identity of lineageIdentities(source)) {
    const slot = ownSlot(state, identity)
    mergeRecord(record, slot.record)
    latestAt = Math.max(latestAt, slot.latestAt ?? 0)
  }
  return { record, latestAt: latestAt || null }
}

const EMPTY_LINEAGE_SLOT_SUMMARY: LineageSlotRecord & { latestAt: number | null } = Object.freeze({
  ...toLineageSlotRecord([]),
  latestAt: null
})

function createLineageSlotSummarySelector(source: WorktreeLineageSource, collapsed: boolean) {
  let inputs: readonly unknown[] = []
  let slot: LineageSlotTimes | null = null
  let stamps: WorkspaceActivityStampSlots | null = null
  let summary: LineageSlotRecord & { latestAt: number | null } = {
    ...toLineageSlotRecord([]),
    latestAt: null
  }
  return (state: LineageSummaryState) => {
    const next = worktreeAgentProjectionInputs(state)
    const previous = slot
    if (!slot || !next.every((value, index) => value === inputs[index])) {
      inputs = next
      slot = selectLineageSlot(state, source)
    }
    if (
      slot !== previous ||
      stamps?.worktreeActivityStamps !== state.worktreeActivityStamps ||
      stamps.folderActivityStamps !== state.folderActivityStamps
    ) {
      const { worktreeActivityStamps, folderActivityStamps } = state
      stamps = { worktreeActivityStamps, folderActivityStamps }
      const live = withLiveStamps(state, source, slot)
      summary = {
        ...(collapsed ? live.record : toLineageSlotRecord([])),
        latestAt: live.latestAt
      }
    }
    return summary
  }
}

export function useLineageSlotSummary(
  source: WorktreeLineageSource,
  collapsed: boolean
): {
  exceptions: SlotException[]
  latestAt: number | null
} {
  const select = useMemo(
    () => createLineageSlotSummarySelector(source, collapsed),
    [source, collapsed]
  )
  const summary = useAppStoreFieldsWhen(
    source.length > 0,
    lineageSummaryFields,
    useShallow(select),
    EMPTY_LINEAGE_SLOT_SUMMARY
  )
  return useMemo(
    () => ({ exceptions: fromLineageSlotRecord(summary), latestAt: summary.latestAt }),
    [summary]
  )
}

export function selectLineageLatestAt(
  state: LineageSummaryState,
  source: WorktreeLineageSource
): number | null {
  return withLiveStamps(state, source, selectLineageSlot(state, source)).latestAt
}
