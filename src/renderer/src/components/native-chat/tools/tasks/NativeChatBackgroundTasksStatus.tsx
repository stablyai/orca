import { useTranslate } from '@/i18n/use-translate'
import { useMemo } from 'react'
import type { AgentSessionBackgroundTask } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { AgentChildRowContext } from '../../../../../../shared/agent-status/presentation/agent-child-row-model'
import type { AgentChildWorkView } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { compareWorkerDockEntries } from '../../../../../../shared/orchestration/dock/worker-dock'
import { structuredSessionBackgroundTaskGroups } from './background-task-roster'
import {
  buildProviderCountState,
  buildProviderDockRows,
  providerHeldStopTitle
} from './background-task-dock-rows'
import { useWorkerDockStructuralValue } from './dock/NativeChatWorkerDockFrame'
import { WorkerDockRoster } from './dock/WorkerDockRoster'
import type { WorkerDockElsewhereEntry } from '../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import type { WorkerDockExpandedDetail } from './dock/worker-dock-open'

export function NativeChatBackgroundTasksStatus(liveProps: {
  tasks: readonly AgentSessionBackgroundTask[]
  settledTasks: readonly AgentSessionBackgroundTask[]
  /** The host's child views, when it publishes them; rows then read these instead of the tasks. */
  childViews?: readonly AgentChildWorkView[]
  /** Use the sidebar’s parent context to qualify child state; without it, trust reported live claims. */
  childRowContext?: AgentChildRowContext
  /** Host time of the latest accepted send. */
  lastSendAt?: number
  supportsTaskStop: boolean
  /** Offer untargeted Stop only when the provider can perform it. */
  offersStopAll: boolean
  /** Some running work is not listed, so the rows are not the whole roster. */
  incomplete?: boolean
  /** The worker read failed. */
  unavailable?: boolean
  stoppingTaskIds: ReadonlySet<string>
  stoppingAll: boolean
  /** Let monitoring speak only when idle; a running turn owns the indicator. */
  indicatorActive: boolean
  isVisible: boolean
  /** Parent-owned expansion survives temporary empty rosters, which unmount this strip and flush settled rows. */
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  onStop: (taskId?: string) => void
  /** Open a listed agent's own view. */
  onShowAgent?: (providerId: string) => void
  /** Open one agent of a workflow run. */
  onShowWorkflowAgent?: (agentId: string) => void
  onShowProviderDetails?: (row: WorkerDockRowView, opener: HTMLElement) => void
  /** The agent whose view the pane shows. */
  currentAgentId?: string | null
  workerRows?: ReadonlyMap<string, WorkerDockRowView>
  workerIdentities?: readonly {
    id: string
    /** Absent on an orchestration worker's identity. */
    kind?: string
    state: WorkerDockRowView['state']
    changedAt: number | null
    settlement: string | null
    ownerActionsAvailable: boolean
  }[]
  sessionId?: string
  onOpenWorker?: (row: WorkerDockRowView, opener: HTMLElement) => void
  expandedWorkerDetail?: WorkerDockExpandedDetail | null
  onWorkerAction?: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  onClearAll?: () => void
  loadWindow?: (anchor: string) => Promise<void>
  /** Work running in chats this chat handed work to (read-only rows). */
  elsewhere?: readonly WorkerDockElsewhereEntry[]
  onOpenElsewhere?: (entry: WorkerDockElsewhereEntry, opener: HTMLElement) => void
}): React.JSX.Element {
  const t = useTranslate()
  const props = useWorkerDockStructuralValue(liveProps)
  const groups = useMemo(
    () =>
      structuredSessionBackgroundTaskGroups(
        props.tasks,
        props.settledTasks,
        props.childViews,
        props.childRowContext
      ),
    [props.tasks, props.settledTasks, props.childViews, props.childRowContext]
  )
  const holdingStructure = props !== liveProps
  const countGroups = useMemo(
    () =>
      holdingStructure
        ? structuredSessionBackgroundTaskGroups(
            liveProps.tasks,
            liveProps.settledTasks,
            liveProps.childViews,
            liveProps.childRowContext
          )
        : groups,
    [
      holdingStructure,
      liveProps.tasks,
      liveProps.settledTasks,
      liveProps.childViews,
      liveProps.childRowContext,
      groups
    ]
  )
  const workers = liveProps.workerIdentities
  const { countIdentities, heldStop } = useMemo(() => {
    const providerState = buildProviderCountState({
      groups: countGroups,
      childViews: liveProps.childViews,
      lastSendAt: liveProps.lastSendAt,
      trackHeldStop: holdingStructure && !workers?.length
    })
    return {
      countIdentities: [...(workers ?? []), ...providerState.countIdentities],
      heldStop: providerState.heldStop
    }
  }, [workers, liveProps.childViews, liveProps.lastSendAt, countGroups, holdingStructure])
  const providerRows = useMemo(
    () =>
      buildProviderDockRows({
        groups,
        childViews: props.childViews,
        childRowContext: props.childRowContext,
        lastSendAt: props.lastSendAt,
        sessionId: props.sessionId,
        supportsTaskStop: props.supportsTaskStop,
        t
      }),
    [
      groups,
      props.childViews,
      props.childRowContext,
      props.lastSendAt,
      props.sessionId,
      props.supportsTaskStop,
      t
    ]
  )
  const rows = useMemo(
    () =>
      new Map([...(props.workerRows ?? []), ...providerRows.map((row) => [row.id, row] as const)]),
    [props.workerRows, providerRows]
  )
  const identities = useMemo(
    () => [...(props.workerIdentities ?? []), ...providerRows].sort(compareWorkerDockEntries),
    [props.workerIdentities, providerRows]
  )
  const heldTitle = heldStop && providerHeldStopTitle(heldStop, t)
  return (
    <WorkerDockRoster
      rows={rows}
      identities={identities}
      countIdentities={countIdentities}
      holdingStructure={holdingStructure}
      heldStop={heldStop?.run}
      heldTitle={heldTitle}
      visible={props.isVisible}
      incomplete={props.incomplete}
      unavailable={props.unavailable}
      stopAll={
        props.offersStopAll
          ? { pending: props.stoppingAll, onStop: () => props.onStop() }
          : undefined
      }
      // Open or closed is the user's own choice, never part of the structure a gesture holds:
      // the toggle always reads and sets the live value.
      expanded={liveProps.expanded}
      onExpandedChange={liveProps.onExpandedChange}
      expandedDetail={liveProps.expandedWorkerDetail}
      pending={
        new Set([
          ...props.stoppingTaskIds,
          ...[...rows.values()]
            .filter((row) => row.providerId && props.stoppingTaskIds.has(row.providerId))
            .map((row) => row.id)
        ])
      }
      onOpen={(row, opener, agentId) => {
        if (agentId !== undefined) {
          props.onShowWorkflowAgent?.(agentId)
        } else if (row.kind === 'worker') {
          props.onOpenWorker?.(row, opener)
        } else if (row.kind !== 'agent' || row.settlement) {
          // Only an agent's activity streams into the conversation, filed under the provider's id.
          props.onShowProviderDetails?.(row, opener)
        } else if (row.providerId) {
          props.onShowAgent?.(row.providerId)
        }
      }}
      onAction={(row, action) => {
        if (row.kind === 'worker' || action === 'clear') {
          props.onWorkerAction?.(row, action)
        } else if (action === 'stop' && row.providerId) {
          props.onStop(row.providerId)
        }
      }}
      onClearAll={() => props.onClearAll?.()}
      loadWindow={props.loadWindow}
      elsewhere={props.elsewhere}
      onOpenElsewhere={props.onOpenElsewhere}
    />
  )
}
