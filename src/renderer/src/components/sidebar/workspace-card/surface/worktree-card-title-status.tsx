import React, { createContext, useCallback, useContext, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'

import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import {
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { lineageLaneStatus } from './worktree-card-lineage-lane-status'
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../../../shared/worktree/host-qualified-identity'
import { selectAgentRowsUnread } from '../activity/worktree-card-agent-ack-inputs'
import { selectSendTargetControlInputs } from '../activity/worktree-card-send-target-inputs'
import { useWorktreeAgentExpansionState } from '../activity/worktree-card-agents-expansion-state'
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
import { useTranslate } from '@/i18n/use-translate'
import {
  selectEphemeralVmWorkspaceRuntime,
  selectEphemeralVmWorkspaceWaking
} from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import {
  getEphemeralVmHostState,
  type ExecutionHostVmState
} from '../../../../../../shared/execution-host/execution-host-health'
import type { EphemeralVmFailure } from '../../../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { selectIsSleepingWorktree } from '../../workspace-actions/sleep/use-worktree-sleep-state'
import {
  WorktreeCardSlot,
  WorktreeCardTitlePills,
  WorktreeCardTitleTime
} from '../slots/WorktreeCardSlot'
import { WorkspaceBrailleSpinner } from './WorkspaceBrailleSpinner'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'

const NO_DESCENDANTS: readonly HostScopedWorktreeKey[] = []
const NO_EXCEPTIONS: readonly SlotException[] = []

type TitleStatus = {
  offline: boolean
  sleeping: boolean
  vmState: ExecutionHostVmState | null
  vmFailure: EphemeralVmFailure | null
  /** What the title speaks for: hidden agents, collapsed child workspaces, the workspace's own unread. */
  exceptions: readonly SlotException[]
  /** Dot and bold: any unread the card holds, including a visible agent line's. */
  unread: boolean
  /** The lane status collapsed descendants claim (needs you, failed, working); null when quiet. */
  lineageStatus: WorktreeStatus | null
  /** Live working / monitoring activity across the workspace or collapsed descendants. */
  liveWork: 'working' | 'monitoring' | null
  at: number | null
  resolveTargets: (kind: SlotException['kind']) => SlotTarget[]
}

const TitleStatusContext = createContext<TitleStatus | null>(null)

function useSlotAgentSignals(agents: DashboardAgentRow[]): SlotAgentSignals {
  // Same acknowledgement records the agent rows read, so unread means the same in both places.
  const unread = useAppStore(useShallow((s) => selectAgentRowsUnread(s, agents)))
  return useMemo(() => buildSlotAgentSignals(agents, unread), [agents, unread])
}

/**
 * Computes the card's rolled-up status once, for the status lane, the title and the title's
 * right-hand slot: rows mount by the hundreds, so the three must not each subscribe.
 */
export function WorktreeCardTitleStatusProvider({
  card,
  children
}: {
  card: WorktreeCardController
  children: React.ReactNode
}): React.JSX.Element {
  const { worktree, showInlineAgentList, lineageCollapsed, lineageDescendantIdentities } = card
  const agents = card.inlineAgentRows
  const signals = useSlotAgentSignals(agents)
  const offline = card.isRuntimeDisconnected || card.isSshDisconnected
  const { sleeping, vmRuntime, vmWaking } = useAppStore(
    useShallow((s) => ({
      sleeping: selectIsSleepingWorktree(s, worktree.id),
      vmRuntime: selectEphemeralVmWorkspaceRuntime(s, worktree.id),
      vmWaking: selectEphemeralVmWorkspaceWaking(s, worktree.id)
    }))
  )
  const vmState: ExecutionHostVmState | null = vmRuntime
    ? getEphemeralVmHostState(vmRuntime.status, vmWaking)
    : null
  const vmFailure = vmRuntime?.failure ?? null
  const identity = composeWorktreeHostIdentity(worktree.hostId ?? 'local', worktree.id)
  const markedByUser = useAppStore((s) => Boolean(s.workspacesMarkedUnreadByUser[identity]))
  const pickingSendTarget = useAppStore(
    (s) => selectSendTargetControlInputs(s, worktree.id).targetMode !== null
  )
  const { compactRootListExpanded } = useWorktreeAgentExpansionState(worktree.id, worktree.hostId)
  // In the redesigned newStyle, agents fold behind the Line-2 AgentMarkStack until clicked or send-target mode.
  const foldedBehindSummary =
    card.agentActivityDisplayMode === 'compact' &&
    signals.rootCount > 0 &&
    !compactRootListExpanded &&
    !pickingSendTarget
  const linesShown = showInlineAgentList && signals.rootCount > 0 && !foldedBehindSummary
  const descendants = lineageDescendantIdentities ?? NO_DESCENDANTS
  const hiddenDescendants = lineageCollapsed ? descendants : NO_DESCENDANTS
  const lineage = useLineageSlotSummary(descendants, lineageCollapsed)
  const collapsedLineage = lineage.exceptions
  const activityKey = useMemo(
    () => composeWorktreeHostIdentity(worktree.hostId, worktree.id),
    [worktree.hostId, worktree.id]
  )
  const activityAt = useAppStore((s) =>
    selectWorkspaceLastActivityAt(selectActivityStampsFor(s, worktree.id), worktree, activityKey)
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
  const workspaceUnread = useAppStore(selectWorkspaceUnread)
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
  const at = slot.kind === 'status' ? slot.at : null
  // Why: a collapsed parent rolls up its children's unread agent lines, so each child must show
  // the same dot even when the line is visible, or expanding hides where the unread came from.
  const unread = titleRowUnread({ lines: signals.allSignals, collapsedLineage, workspaceUnread })
  const lineageStatus = lineageLaneStatus(collapsedLineage)
  const ownWorking = signals.allSignals.some((s) => s.kind === 'working' && !s.monitoring)
  const ownMonitoring = signals.allSignals.some((s) => s.kind === 'working' && s.monitoring)
  const childWorking = collapsedLineage.some((s) => s.kind === 'working' && !s.monitoring)
  const childMonitoring = collapsedLineage.some((s) => s.kind === 'working' && s.monitoring)
  const liveWork: 'working' | 'monitoring' | null =
    ownWorking || childWorking ? 'working' : ownMonitoring || childMonitoring ? 'monitoring' : null
  const value = useMemo<TitleStatus>(
    () => ({
      offline,
      sleeping,
      vmState,
      vmFailure,
      exceptions,
      unread,
      lineageStatus,
      liveWork,
      at,
      resolveTargets
    }),
    [
      at,
      exceptions,
      lineageStatus,
      liveWork,
      offline,
      resolveTargets,
      sleeping,
      unread,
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

/** Subscribes to the 30s clock only when a card actually mounts its time slot. */
function LiveTitleTime({
  exceptions,
  at
}: {
  exceptions: readonly SlotException[]
  at: number | null
}): React.JSX.Element {
  const now = useNow(30_000)
  return <WorktreeCardTitleTime exceptions={exceptions} at={at} now={now} />
}

/** The title row's right edge: status (Needs you / Failed / VM state / Braille spinner / offline) + optional 1-line time. */
export function WorktreeCardTitleStatus({
  showTime = true
}: {
  showTime?: boolean
}): React.JSX.Element | null {
  const status = useContext(TitleStatusContext)
  const t = useTranslate()
  if (!status) {
    return null
  }
  if (status.vmState) {
    return (
      <>
        <WorktreeCardVmStateBadge state={status.vmState} failure={status.vmFailure} />
        {showTime ? <LiveTitleTime exceptions={status.exceptions} at={status.at} /> : null}
      </>
    )
  }
  if (status.offline) {
    return <WorktreeCardSlot signal={{ kind: 'offline' }} now={0} />
  }
  const hasLoudPill = status.exceptions.some((e) => e.kind === 'needs' || e.kind === 'failed')
  return (
    <>
      <WorktreeCardTitlePills
        exceptions={status.exceptions}
        resolveTargets={status.resolveTargets}
      />
      {!hasLoudPill && !status.sleeping && status.liveWork === 'working' ? (
        <WorkspaceBrailleSpinner size="md" title={t('sidebar.cardSlot.working', 'Working')} />
      ) : !hasLoudPill && !status.sleeping && status.liveWork === 'monitoring' ? (
        <span className="inline-flex h-4 shrink-0 items-center whitespace-nowrap rounded-[5px] bg-worktree-sidebar-accent px-1.5 text-3xs leading-none font-medium text-muted-foreground">
          {t('sidebar.cardSlot.monitoring', 'Monitoring')}
        </span>
      ) : null}
      {showTime ? <LiveTitleTime exceptions={status.exceptions} at={status.at} /> : null}
    </>
  )
}

/** Line-2 far-right timestamp locked across all 2-line rows so timestamps never jump between lines. */
export function WorktreeCardMetaTime(): React.JSX.Element | null {
  const status = useContext(TitleStatusContext)
  if (!status || (status.offline && !status.vmState)) {
    return null
  }
  return <LiveTitleTime exceptions={status.exceptions} at={status.at} />
}
