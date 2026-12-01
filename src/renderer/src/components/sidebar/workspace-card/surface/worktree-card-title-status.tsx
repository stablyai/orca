import React, { createContext, useCallback, useContext, useMemo } from 'react'
import { Activity, Moon } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'

import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { buildAgentRowLineageTree } from '@/components/dashboard/rows/agent-row-lineage-model'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStore } from '@/store'
import { useHasSleepingMail } from '@/attention/sleeping-mail-worktrees'
import { useWorktreeHasHeldBrowserPrompt } from '@/components/browser-pane/page-prompts/browser-page-prompt-held-state'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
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
import { selectWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { useWorktreeActivityStatuses } from '../activity/use-worktree-activity-statuses'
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
import {
  WorktreeCardSlot,
  WorktreeCardTitlePills,
  WorktreeCardTitleTime
} from '../slots/WorktreeCardSlot'
import { WorktreeCardVmStateBadge } from './WorktreeCardVmStateBadge'

const NO_DESCENDANTS: readonly HostScopedWorktreeKey[] = []
const NO_EXCEPTIONS: readonly SlotException[] = []
const EMPTY_WORKTREE_IDS: readonly string[] = []
const OFFLINE_SLOT_SIGNAL = { kind: 'offline' } as const

type TitleStatus = {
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
  at: number | null
  resolveTargets: (kind: SlotException['kind']) => SlotTarget[]
  agentRows: readonly DashboardAgentRow[]
  slotAgentSignals: SlotAgentSignals
}

const TitleStatusContext = createContext<TitleStatus | null>(null)

function useSlotAgentSignals(agents: DashboardAgentRow[]): SlotAgentSignals {
  // Same acknowledgement records the agent rows read, so unread means the same in both places.
  const unread = useAppStore(useShallow((s) => selectAgentRowsUnread(s, agents)))
  const lineageTree = useMemo(() => buildAgentRowLineageTree(agents), [agents])
  return useMemo(
    () => buildSlotAgentSignals(agents, unread, lineageTree),
    [agents, unread, lineageTree]
  )
}

/**
 * Computes the card's rolled-up status once, for the status lane, the title and the title's
 * right-hand slot: rows mount by the hundreds, so the three must not each subscribe.
 */
export function WorktreeCardTitleStatusProvider({
  card,
  sleeping,
  children
}: {
  card: WorktreeCardController
  sleeping: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const {
    worktree,
    showStatus,
    showInlineAgentList,
    lineageCollapsed,
    lineageDescendantIdentities
  } = card
  const agents = card.inlineAgentRows
  const signals = useSlotAgentSignals(agents)
  const sleepingMail = useHasSleepingMail(worktree.id)
  const pendingBrowserPrompt = useWorktreeHasHeldBrowserPrompt(worktree.id)
  const offline = card.isRuntimeDisconnected || card.isSshDisconnected
  const { vmRuntime, vmWaking } = useAppStore(
    useShallow((s) => ({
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
  // Classic and Experimental v1 fold multiple roots; Experimental v2 folds even a single root behind the mark stack.
  const foldedBehindSummary =
    card.agentActivityDisplayMode === 'compact' &&
    (signals.rootCount > 1 || card.newCardStyleV2) &&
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
  const unread =
    sleepingMail || titleRowUnread({ lines: signals.allSignals, collapsedLineage, workspaceUnread })
  // Roll up workspace-wide working/monitoring to the title row's time slot; collapsed children
  // already roll up on ChildToggle whenever toggleable, so only roll them up here if no chip renders.
  const rollUpChildLiveWork = showStatus && lineageCollapsed && !card.showLineageChildChip
  const ownWorktreeStatus = useAppStore((state) =>
    !showStatus ? 'inactive' : selectWorktreeActivityStatus(state, worktree.id)
  )
  const collapsedChildStatuses = useWorktreeActivityStatuses(
    rollUpChildLiveWork ? (card.lineageChildWorktreeIds ?? EMPTY_WORKTREE_IDS) : EMPTY_WORKTREE_IDS
  )
  const lineageStatus = lineageLaneStatus(collapsedLineage)
  let childWorking = false
  let childMonitoring = false
  for (const childStatus of collapsedChildStatuses.values()) {
    if (childStatus === 'working') {
      childWorking = true
      break
    }
    if (childStatus === 'monitoring') {
      childMonitoring = true
    }
  }
  const ownWorking =
    showStatus &&
    (ownWorktreeStatus === 'working' ||
      signals.allSignals.some((s) => s.kind === 'working' && !s.monitoring))
  const ownMonitoring =
    showStatus &&
    (ownWorktreeStatus === 'monitoring' || signals.allSignals.some((s) => s.kind === 'working'))
  const liveWork: TitleStatus['liveWork'] =
    ownWorking ||
    (rollUpChildLiveWork &&
      (childWorking || collapsedLineage.some((s) => s.kind === 'working' && !s.monitoring)))
      ? 'working'
      : ownMonitoring ||
          (rollUpChildLiveWork &&
            (childMonitoring || collapsedLineage.some((s) => s.kind === 'working')))
        ? 'monitoring'
        : null
  const v2 = card.newCardStyleV2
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

/** Subscribes to the 30s clock only when a card has a timestamp to format. */
function LiveTitleTime({
  exceptions,
  at
}: {
  exceptions: readonly SlotException[]
  at: number | null
}): React.JSX.Element {
  const now = useNow(30_000, at !== null)
  return <WorktreeCardTitleTime exceptions={exceptions} at={at} now={now} />
}

/** The title row's right edge: status (Needs you / Failed / VM state / working / offline) + time. */
export function WorktreeCardTitleStatus(): React.JSX.Element | null {
  const status = useContext(TitleStatusContext)
  const t = useTranslate()
  if (!status) {
    return null
  }
  if (!status.v2) {
    return status.offline ? (
      <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
    ) : (
      <>
        <WorktreeCardTitlePills
          exceptions={status.exceptions}
          resolveTargets={status.resolveTargets}
        />
        <LiveTitleTime exceptions={status.exceptions} at={status.at} />
      </>
    )
  }
  const hasLoudPill = status.exceptions.some((e) => e.kind === 'needs' || e.kind === 'failed')
  const showLiveWorkInTimeSlot =
    status.showStatus &&
    !status.vmState &&
    !status.offline &&
    !hasLoudPill &&
    status.liveWork !== null
  const pendingPromptLabel = t('browserTab.pendingPrompt', 'Page is waiting for a response')
  const workingLabel = t('sidebar.cardSlot.working', 'Working')
  const monitoringLabel = t('sidebar.cardSlot.monitoring', 'Monitoring')
  const sleepingLabel = t('auto.components.sidebar.WorktreeCardStatusSlot.sleeping', 'Sleeping')
  return (
    <>
      {status.showStatus ? (
        <>
          {status.pendingBrowserPrompt ? (
            <span
              role="img"
              aria-label={pendingPromptLabel}
              title={pendingPromptLabel}
              className="inline-flex size-3.5 shrink-0 items-center justify-center"
            >
              <AgentQuestionIcon className="size-3.5 shrink-0" />
            </span>
          ) : null}
          {status.vmState ? (
            <WorktreeCardVmStateBadge
              state={status.vmState}
              failure={status.vmFailure}
              className="size-3.5 p-0"
            />
          ) : status.offline ? (
            <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
          ) : (
            <>
              <WorktreeCardTitlePills
                exceptions={status.exceptions}
                resolveTargets={status.resolveTargets}
              />
              {!hasLoudPill && status.liveWork === null && status.sleeping ? (
                <span
                  role="img"
                  aria-label={sleepingLabel}
                  title={sleepingLabel}
                  className="inline-flex size-3.5 shrink-0 items-center justify-center"
                >
                  <Moon className="size-3 text-muted-foreground" aria-hidden="true" />
                </span>
              ) : null}
            </>
          )}
        </>
      ) : status.offline ? (
        // Why: a disconnected bot line hides live status but must still say it is offline.
        <WorktreeCardSlot signal={OFFLINE_SLOT_SIGNAL} now={0} />
      ) : null}
      {showLiveWorkInTimeSlot ? (
        <span
          role="img"
          aria-label={status.liveWork === 'working' ? workingLabel : monitoringLabel}
          title={status.liveWork === 'working' ? workingLabel : monitoringLabel}
          data-worktree-card-slot={status.liveWork}
          className="inline-flex min-w-[2.5em] shrink-0 items-center justify-end text-3xs leading-none"
        >
          {status.liveWork === 'working' ? (
            <AgentWorkingSpinner className="size-3 border-[1.75px] border-agent-working-text/25 border-t-agent-working-text motion-reduce:border-agent-working-text" />
          ) : (
            <Activity
              className="size-3 text-agent-working-text"
              strokeWidth={2.4}
              aria-hidden="true"
            />
          )}
        </span>
      ) : !status.offline || (status.showStatus && status.vmState) ? (
        <LiveTitleTime exceptions={status.exceptions} at={status.at} />
      ) : null}
    </>
  )
}
