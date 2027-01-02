import React, { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'

import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { buildAgentRowLineageTree } from '@/lib/agent-status/presentation/agent-row-lineage-model'
import { useAppStore } from '@/store'
import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useHasSleepingMail } from '@/attention/sleeping-mail-worktrees'
import { useWorktreeHasHeldBrowserPrompt } from '@/components/browser-pane/page-prompts/browser-page-prompt-held-state'
import {
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import { lineageLaneStatus } from './worktree-card-lineage-lane-status'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '#shared/worktree/host-qualified-identity'
import { selectAgentRowsUnread } from '../activity/worktree-card-agent-ack-inputs'
import { useCardAgentRoots } from '../activity/WorktreeCardAgents'
import { useIsWorktreePickingSendTarget } from '../activity/use-worktree-agent-send-targets'
import { useWorktreeAgentExpansionState } from '../activity/worktree-card-agents-expansion-state'
import { selectWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { subscribeWorktreeActivityFor } from '../activity/worktree-activity-router'
import { useHostScopedWorktreeActivityStatuses } from '../activity/use-worktree-activity-statuses'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import {
  collectLineageSlotTargets,
  useLineageSlotSummary
} from '../slots/worktree-card-slot-rollup'
import {
  buildSlotAgentSignals,
  type SlotAgentSignals
} from '../slots/worktree-card-slot-agent-signals'
import {
  titleRowSlot,
  titleRowUnread,
  type SlotException
} from '../slots/worktree-card-slot-signal'
import {
  expandWorkspaceUnreadTargets,
  slotTargetsFromAgentLines,
  slotTargetsOfKind,
  workspaceUnreadTarget,
  workspaceUnreadTargetsOutsideAgentRows,
  type SlotTarget
} from '../slots/worktree-card-slot-targets'
import { createWorkspaceUnreadSelector } from './worktree-card-workspace-unread-selector'
import {
  getEphemeralVmHostState,
  type ExecutionHostVmState
} from '#shared/execution-host/execution-host-health'
import type { EphemeralVmFailure } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import type { LineageChildRef } from '#shared/sidebar-list/row-types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const NO_DESCENDANTS: readonly HostScopedWorktreeKey[] = []
const NO_EXCEPTIONS: readonly SlotException[] = []
const EMPTY_CHILD_REFS: readonly LineageChildRef[] = []
const EMPTY_UNREAD: readonly boolean[] = []
const getFalse = (): boolean => false
const getInactiveStatus = (): WorktreeStatus => 'inactive'
const getEmptyUnread = (): readonly boolean[] => EMPTY_UNREAD
// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()
const subscribeAppStore = (listener: () => void): (() => void) => useAppStore.subscribe(listener)

function createAgentRowsUnreadSelector(agents: readonly DashboardAgentRow[]) {
  let previous: boolean[] = []
  return (
    agentStatusByPaneKey: AppState['agentStatusByPaneKey'],
    acknowledgedAgentsByPaneKey: AppState['acknowledgedAgentsByPaneKey']
  ): readonly boolean[] => {
    const next = selectAgentRowsUnread(
      { agentStatusByPaneKey, acknowledgedAgentsByPaneKey },
      agents
    )
    if (
      next.length === previous.length &&
      next.every((value, index) => value === previous[index])
    ) {
      return previous
    }
    previous = next
    return next
  }
}

export type TitleStatus = {
  v2: boolean
  showStatus: boolean
  offline: boolean
  sleeping: boolean
  vmState: ExecutionHostVmState | null
  vmFailure: EphemeralVmFailure | null
  /** What the title speaks for: hidden agents, collapsed child workspaces, the workspace's own unread. */
  exceptions: readonly SlotException[]
  /** Bold title: any unread the card holds, including a visible agent line's. */
  unread: boolean
  pendingBrowserPrompt: boolean
  /** The lane status collapsed descendants claim (needs you, failed, working); null when quiet. */
  lineageStatus: WorktreeStatus | null
  /** Live working / monitoring activity across the workspace or collapsed descendants. */
  liveWork: 'working' | 'monitoring' | null
  ownAttention: 'needs' | 'failed' | null
  at: number | null
  resolveTargets: (kind: SlotException['kind']) => SlotTarget[]
  agentRows: readonly DashboardAgentRow[]
  slotAgentSignals: SlotAgentSignals
}

const TitleStatusContext = createContext<TitleStatus | null>(null)

function useSlotAgentSignals(agents: DashboardAgentRow[]): SlotAgentSignals {
  const hasAgents = agents.length > 0
  // Same acknowledgement records the agent rows read, so unread means the same in both places.
  const selectUnread = useMemo(
    () => (hasAgents ? createAgentRowsUnreadSelector(agents) : getEmptyUnread),
    [agents, hasAgents]
  )
  const unread = useAppStoreFieldsWhen(
    hasAgents,
    ['agentStatusByPaneKey', 'acknowledgedAgentsByPaneKey'],
    (s) => selectUnread(s.agentStatusByPaneKey, s.acknowledgedAgentsByPaneKey),
    EMPTY_UNREAD
  )
  const lineageTree = useMemo(() => buildAgentRowLineageTree(agents), [agents])
  return useMemo(
    () => buildSlotAgentSignals(agents, unread, lineageTree),
    [agents, unread, lineageTree]
  )
}

function tabActivityAt(entry: WorktreeCardController['tab']) {
  return entry && entry.among > 1 ? (entry.tab.lastFocusedAt ?? entry.tab.createdAt) : null
}

/**
 * Computes the card's rolled-up status once, for the status lane, the title and the title's
 * right-hand slot: rows mount by the hundreds, so the three must not each subscribe.
 */
export function WorktreeCardTitleStatusProvider({
  card,
  sleeping,
  standaloneThreads = false,
  children
}: {
  card: WorktreeCardController
  sleeping: boolean
  standaloneThreads?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const {
    worktree,
    showStatus,
    showInlineAgentList,
    lineageCollapsed,
    lineageDescendantIdentities
  } = card
  const v2 = card.newCardStyleV2
  // Open in another window, the row is its title and child control in every style: no status lane, no agent lines.
  const moved = Boolean(card.windowMarkerOwnerKey)
  const agents = card.inlineAgentRows
  const signals = useSlotAgentSignals(agents)
  const sleepingMail = useHasSleepingMail(worktree.id, v2 && !card.tab?.besideAgents)
  const pendingBrowserPrompt = useWorktreeHasHeldBrowserPrompt(worktree.id, v2 && !card.tab)
  const offline = card.isRuntimeDisconnected || card.isSshDisconnected
  // Why: only v2's title shows VM state; v1's status lane already subscribes to it.
  const vmRuntime = useAppStoreKeyWhen(
    v2,
    'ephemeralVmRuntimesByWorkspaceId',
    (map) => map[worktree.id] ?? null,
    null
  )
  const vmWaking = useAppStoreKeyWhen(
    v2,
    'wakingEphemeralVmWorkspaceIds',
    (map) => map[worktree.id] === true,
    false
  )
  const vmState: ExecutionHostVmState | null = vmRuntime
    ? getEphemeralVmHostState(vmRuntime.status, vmWaking)
    : null
  const vmFailure = vmRuntime?.failure ?? null
  const identity = composeWorktreeHostIdentity(worktree.hostId ?? 'local', worktree.id)
  const markedByUser = useAppStoreKeyWhen(
    worktree.isUnread,
    'workspacesMarkedUnreadByUser',
    (map) => Boolean(map[identity]),
    false
  )
  // The card filters roots by host after resolving lineage. A parent can be on another host.
  const rootCount = useCardAgentRoots(worktree.id, worktree.hostId).roots.length
  // Only Minimal's compact mark stack folds a single root. Standalone threads always show their rows.
  const compact = card.agentActivityDisplayMode === 'compact'
  const canFoldBehindSummary =
    !standaloneThreads && showInlineAgentList && rootCount > 0 && (rootCount > 1 || (compact && v2))
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktree.id, canFoldBehindSummary)
  const { compactRootListExpanded, fullRootListCollapsed } = useWorktreeAgentExpansionState(
    worktree.id,
    worktree.hostId,
    canFoldBehindSummary
  )
  const foldedBehindSummary =
    canFoldBehindSummary &&
    !pickingSendTarget &&
    (compact ? !compactRootListExpanded : fullRootListCollapsed)
  const linesShown =
    !moved && !card.compactLine && showInlineAgentList && rootCount > 0 && !foldedBehindSummary
  const descendants = lineageDescendantIdentities ?? NO_DESCENDANTS
  const hiddenDescendants = lineageCollapsed ? descendants : NO_DESCENDANTS
  const lineage = useLineageSlotSummary(descendants, lineageCollapsed)
  const collapsedLineage = lineage.exceptions
  const activityKey = useMemo(
    () => composeWorktreeHostIdentity(worktree.hostId, worktree.id),
    [worktree.hostId, worktree.id]
  )
  const activityAt = useAppStoreFields(
    ['worktreeActivityStamps', 'folderActivityStamps'],
    ({ worktreeActivityStamps, folderActivityStamps }) =>
      selectWorkspaceLastActivityAt(
        selectActivityStampsFor({ worktreeActivityStamps, folderActivityStamps }, worktree.id),
        worktree,
        activityKey
      )
  )
  const lastActivityAt = activityAt > 0 ? activityAt : null
  const visibleAgentTargets = useMemo(
    () => (linesShown ? slotTargetsFromAgentLines(worktree.id, signals, worktree.hostId) : []),
    [linesShown, signals, worktree.hostId, worktree.id]
  )
  const selectWorkspaceUnread = useMemo(
    () => createWorkspaceUnreadSelector(worktree, visibleAgentTargets),
    [visibleAgentTargets, worktree]
  )
  const getWorkspaceUnreadSnapshot = useCallback(
    () => selectWorkspaceUnread(getAppStoreState()),
    [selectWorkspaceUnread]
  )
  const workspaceUnread = useSyncExternalStore(
    worktree.isUnread ? subscribeAppStore : subscribeToNothing,
    worktree.isUnread ? getWorkspaceUnreadSnapshot : getFalse,
    getFalse
  )
  const slot = titleRowSlot({
    offline,
    lines: signals.allSignals,
    collapsedLineage,
    workspaceUnread: workspaceUnread ? { manual: markedByUser } : null,
    ownLinesShown: linesShown,
    lastActivityAt,
    lineageLatestAt: lineage.latestAt
  })
  const resolveTargets = useCallback(
    (kind: SlotException['kind']) => {
      const state = useAppStore.getState()
      return slotTargetsOfKind(
        [
          ...expandWorkspaceUnreadTargets(state, [
            ...(linesShown ? [] : slotTargetsFromAgentLines(worktree.id, signals, worktree.hostId)),
            ...collectLineageSlotTargets(state, hiddenDescendants)
          ]),
          ...(workspaceUnread
            ? workspaceUnreadTargetsOutsideAgentRows(
                state,
                workspaceUnreadTarget(worktree.id, lastActivityAt, worktree.hostId),
                visibleAgentTargets
              )
            : [])
        ],
        kind
      )
    },
    [
      hiddenDescendants,
      lastActivityAt,
      linesShown,
      signals,
      visibleAgentTargets,
      workspaceUnread,
      worktree.hostId,
      worktree.id
    ]
  )
  const exceptions = slot.kind === 'status' ? slot.exceptions : NO_EXCEPTIONS
  // Cards that share a workspace would otherwise all give its one time.
  const tabAt = slot.kind === 'status' ? tabActivityAt(card.tab) : null
  // An offline slot has no time; a worker row falls back to it when its status is hidden.
  const at = tabAt ?? (slot.kind === 'status' ? slot.at : card.compactLine ? lastActivityAt : null)
  // Why: v1 shows sleeping mail as its lane dot; v2 has no lane, so it bolds the title instead.
  const unread =
    (v2 && sleepingMail) ||
    titleRowUnread({ lines: signals.allSignals, collapsedLineage, workspaceUnread })
  // v2 rolls workspace-wide working/monitoring up to the title row's time slot. Direct children's
  // terminal status already rolls up on ChildToggle when it renders; agent rows of every collapsed
  // descendant (collapsedLineage) always roll up here, since the chip only sees direct children.
  const view = useAppStateView()
  const trackOwnWorktreeStatus = (v2 || moved) && showStatus
  const rollUpLineageLiveWork = trackOwnWorktreeStatus && lineageCollapsed
  const rollUpChildLiveWork = rollUpLineageLiveWork && !card.showLineageChildChip
  const activityHostId = getWorktreeExecutionHostId(worktree, card.repo)
  const subscribeOwnWorktreeStatus = useCallback(
    (listener: () => void) => subscribeWorktreeActivityFor(worktree.id, listener),
    [worktree.id]
  )
  const getOwnWorktreeStatusSnapshot = useCallback(
    () => selectWorktreeActivityStatus(view.getState(), worktree.id, activityHostId),
    [activityHostId, view, worktree.id]
  )
  const ownWorktreeStatus = useAppViewExternalStore(
    trackOwnWorktreeStatus ? subscribeOwnWorktreeStatus : subscribeToNothing,
    trackOwnWorktreeStatus ? getOwnWorktreeStatusSnapshot : getInactiveStatus,
    getInactiveStatus
  )
  const collapsedChildStatuses = useHostScopedWorktreeActivityStatuses(
    rollUpChildLiveWork ? (card.lineageChildRefs ?? EMPTY_CHILD_REFS) : EMPTY_CHILD_REFS
  )
  const lineageStatus = lineageLaneStatus(collapsedLineage)
  let childWorking = false
  let childMonitoring = false
  let childAttention: TitleStatus['ownAttention'] = null
  for (const childStatus of collapsedChildStatuses.values()) {
    if (childStatus === 'permission') {
      childAttention = 'needs'
    } else if (childStatus === 'failed' && childAttention === null) {
      childAttention = 'failed'
    } else if (childStatus === 'working') {
      childWorking = true
    }
    if (childStatus === 'monitoring') {
      childMonitoring = true
    }
  }
  const ownWorking =
    trackOwnWorktreeStatus &&
    (ownWorktreeStatus === 'working' ||
      signals.allSignals.some((s) => s.kind === 'working' && !s.monitoring))
  const ownMonitoring =
    trackOwnWorktreeStatus &&
    (ownWorktreeStatus === 'monitoring' || signals.allSignals.some((s) => s.kind === 'working'))
  const liveWork: TitleStatus['liveWork'] =
    ownWorking ||
    childWorking ||
    (rollUpLineageLiveWork && collapsedLineage.some((s) => s.kind === 'working' && !s.monitoring))
      ? 'working'
      : ownMonitoring ||
          childMonitoring ||
          (rollUpLineageLiveWork && collapsedLineage.some((s) => s.kind === 'working'))
        ? 'monitoring'
        : null
  // Why: v2 has no status lane, so a needs/failed status only the terminal title reports
  // (no agent row says it) must still reach the title.
  const ownAttention: TitleStatus['ownAttention'] = !trackOwnWorktreeStatus
    ? null
    : ownWorktreeStatus === 'permission' && !signals.allSignals.some((s) => s.kind === 'needs')
      ? 'needs'
      : ownWorktreeStatus === 'failed' && !signals.allSignals.some((s) => s.kind === 'failed')
        ? 'failed'
        : childAttention
  const value = useMemo<TitleStatus>(
    () => ({
      v2,
      showStatus,
      offline,
      sleeping,
      vmState,
      vmFailure,
      exceptions,
      unread,
      pendingBrowserPrompt,
      lineageStatus,
      liveWork,
      ownAttention,
      at,
      resolveTargets,
      agentRows: agents,
      slotAgentSignals: signals
    }),
    [
      agents,
      at,
      exceptions,
      lineageStatus,
      liveWork,
      offline,
      ownAttention,
      pendingBrowserPrompt,
      resolveTargets,
      showStatus,
      signals,
      sleeping,
      unread,
      v2,
      vmFailure,
      vmState
    ]
  )
  return <TitleStatusContext.Provider value={value}>{children}</TitleStatusContext.Provider>
}

/** True while the card holds an unread result: its own, any of its agents' or a collapsed child's. */
export function useWorktreeCardRolledUpUnread(): boolean {
  return useContext(TitleStatusContext)?.unread === true
}

/** What collapsed child workspaces claim for the lane, so a running child shows on its parent. */
export function useWorktreeCardLineageLaneStatus(): WorktreeStatus | null {
  return useContext(TitleStatusContext)?.lineageStatus ?? null
}

/** Reuses the card surface's agent signals (including lineage root rows) when the caller reads the same agent list. */
export function useWorktreeCardAgentSignals(
  agents: readonly DashboardAgentRow[]
): SlotAgentSignals | undefined {
  const status = useContext(TitleStatusContext)
  return status && status.agentRows === agents ? status.slotAgentSignals : undefined
}

/** The card's rolled-up title status, or null outside a new-style card. */
export function useWorktreeCardTitleStatus(): TitleStatus | null {
  return useContext(TitleStatusContext)
}
