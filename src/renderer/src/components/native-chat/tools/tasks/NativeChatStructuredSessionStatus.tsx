import { useChatMemberLimits, useChatOpensAgentAt } from '@/lib/bots/use-bot-member-limit'
import { workflowAgentViewId } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-workflow-agent-view'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { WorkerDockMoveContext, WorkerDockStartContext } from './dock/worker-dock-move'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatPinnedWorkerApprovals } from '../../worker-approvals/native-chat-worker-approval-feed'
import { useWorkerDockFeed } from '@/runtime/native-chat/orchestration/worker-dock-feed'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import type {
  WorkerDockElsewhereEntry,
  WorkerDockSnapshot
} from '../../../../../../shared/orchestration/dock/worker-dock'
import {
  openWorkerDockElsewhere,
  useWorkerDockExpandedDetail,
  workerDockRowEnding
} from './dock/worker-dock-open'
import { useWorkerDockOwnerActions } from './dock/use-worker-dock-owner-actions'
import { WorkerDockFeedLossesContext, workerDockStopBlock } from './dock/worker-dock-stop-check'
import {
  useWorkerDockFailureFocusHandoff,
  WorkerDockFailureStrip
} from './dock/WorkerDockFailureStrip'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import {
  ORCHESTRATION_PAIRED_WORKER_DOCK_OWNER_RUNTIME_CAPABILITY,
  ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY
} from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { pairedHostClientCapabilities } from '@/runtime/rpc/targets/paired-host-client-capabilities'
import { NativeChatBackgroundTasksStatus } from './NativeChatBackgroundTasksStatus'
import { workerDockOpenerPane } from './dock/worker-dock-focus-return'
import { structuredReadOwnerKey } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import type { StructuredSessionBackgroundTasksView } from '../../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import { useStructuredSessionChildRowContext } from './use-structured-session-child-row-context'
import type { StructuredSessionTaskStop } from './use-structured-session-task-stop'
import { openNativeChatSubagent } from '@/lib/agent-session/navigation/native-chat-open-subagent'

const WorkerDockProviderDetailsDialog = lazyWithRetry(
  () =>
    import('./dock/WorkerDockProviderDetailsDialog').then((module) => ({
      default: module.WorkerDockProviderDetailsDialog
    })),
  { reloadKey: 'worker-dock-provider-details-dialog' }
)

/** An exited worker whose dispatch is still open is not settled: with the feed away it has no Stop. */
function workerDockRowSettled(row: { state: string; settlement: string | null }): boolean {
  return (
    row.state === 'failed' ||
    row.state === 'saving' ||
    (row.state === 'unexpected' && Boolean(row.settlement))
  )
}

export function NativeChatStructuredSessionStatus(props: {
  sessionId: string
  target?: RuntimeClientTarget
  /** The session's own status row, whose verdict the strip's children read; also names the pane a picked agent opens in. */
  paneKey: string
  isVisible: boolean
  /** The session's background work. */
  backgroundTasks: StructuredSessionBackgroundTasksView
  stop: StructuredSessionTaskStop
  /** The agent whose view the pane shows, marked current in the strip. */
  currentAgentId?: string | null
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<{ sessionId: string; expanded: boolean } | null>(null)
  const childRowContext = useStructuredSessionChildRowContext(
    props.paneKey,
    props.isVisible && props.backgroundTasks.show && Boolean(props.backgroundTasks.children?.length)
  )
  const { backgroundTasks, stop } = props
  const { children, finishedRuns } = backgroundTasks
  const target = props.target ?? LOCAL
  // A paired host takes Clear and Stop from a client it counts as a person once it says it does; an
  // older host or another client is refused, so its rows keep pointing to the computer they run on.
  const pairedOwnerActions = useRuntimeEnvironmentCapability(
    target.kind === 'environment' && pairedHostCountsThisClientAsPerson()
      ? target.environmentId
      : null,
    ORCHESTRATION_PAIRED_WORKER_DOCK_OWNER_RUNTIME_CAPABILITY
  )
  const memberReason = useChatMemberLimits(target, null).bot
  const opensWorkers = useChatOpensAgentAt()()
  const ownerActionsAvailable = target.kind === 'local' || (pairedOwnerActions && !memberReason)
  const expandedHere = expanded?.sessionId === props.sessionId && expanded.expanded
  const childViews = useMemo(
    () => (finishedRuns?.length ? [...(children ?? []), ...finishedRuns] : children),
    [children, finishedRuns]
  )
  const feed = useWorkerDockFeed(
    target,
    props.sessionId,
    props.isVisible,
    backgroundTasks.workerDock,
    expandedHere
  )
  const approvals = useNativeChatPinnedWorkerApprovals(target, feed.party)
  const openApprovals = useMemo(
    () =>
      new Map(
        approvals
          .filter((entry) => entry.approval.state === 'open')
          .map((entry) => [entry.approval.worker.dispatchId, entry])
      ),
    [approvals]
  )
  const identityById = useMemo(
    () => new Map((feed.snapshot?.identities ?? []).map((row) => [row.id, row])),
    [feed.snapshot?.identities]
  )
  const workerRows = useMemo(
    () =>
      new Map(
        [...feed.rows].map(([id, detail]) => {
          const row = withCurrentLifecycle(detail, identityById.get(id))
          const settled = workerDockRowSettled(row)
          const prompt = approvalLabels(row, settled)
            ? openApprovals.get(row.dispatchId)
            : undefined
          return [
            id,
            !feed.available && !settled
              ? { ...row, state: 'unavailable' as const, changedAt: null, stoppable: false }
              : prompt
                ? {
                    ...row,
                    state: 'needs-you' as const,
                    changedAt: Date.parse(prompt.askedAt ?? prompt.at),
                    question: prompt.approval.summary.title
                  }
                : row
          ]
        })
      ),
    [feed.rows, identityById, feed.available, openApprovals]
  )
  const workerIdentities = useMemo(
    () =>
      feed.snapshot?.identities.map((row) => {
        const settled = workerDockRowSettled(row)
        const prompt = approvalLabels(row, settled) ? openApprovals.get(row.dispatchId) : undefined
        return !feed.available && !settled
          ? { ...row, state: 'unavailable' as const, changedAt: null }
          : prompt
            ? {
                ...row,
                state: 'needs-you' as const,
                changedAt: Date.parse(prompt.askedAt ?? prompt.at)
              }
            : row
      }),
    [feed.snapshot?.identities, feed.available, openApprovals]
  )
  const controlledWorkerRows = useMemo(
    () =>
      new Map(
        [...workerRows].map(([id, row]) => [
          id,
          {
            ...row,
            ownerActionsAvailable: ownerActionsAvailable && row.ownerActionsAvailable,
            opensNothing: !opensWorkers && !workerDockRowEnding(row)
          }
        ])
      ),
    [workerRows, ownerActionsAvailable, opensWorkers]
  )
  const controlledWorkerIdentities = useMemo(
    () =>
      workerIdentities?.map((row) => ({
        ...row,
        ownerActionsAvailable: ownerActionsAvailable && row.ownerActionsAvailable
      })),
    [workerIdentities, ownerActionsAvailable]
  )
  const [providerDetails, setProviderDetails] = useState<{
    row: WorkerDockRowView
    opener: HTMLElement
    /** The session and host it was opened for; another one closes it. */
    owner: string
    pane: Element | null
  } | null>(null)
  const detailsOwner = structuredReadOwnerKey(props.sessionId, target)
  // Another session or host closes the dialog during render, so it never shows the old one's text.
  if (providerDetails && providerDetails.owner !== detailsOwner) {
    setProviderDetails(null)
  }
  const shownDetails = providerDetails?.owner === detailsOwner ? providerDetails : null
  // Other chats rows are read-only counts; with the feed lost they could be stale, so none show.
  const elsewhere = feed.available ? feed.snapshot?.elsewhere : undefined
  const elsewhereOpen = useCallback(
    (entry: WorkerDockElsewhereEntry) => openWorkerDockElsewhere(entry, target),
    [target]
  )
  // Read live when a Stop or its Retry is sent, never from rows a held press kept on screen.
  const stopBlock = useLatestHandler((row: WorkerDockRowView, party: string) =>
    workerDockStopBlock(row, party, {
      party: feed.party,
      available: feed.available,
      rows: controlledWorkerRows,
      identities: controlledWorkerIdentities
    })
  )
  // A focused Retry or Dismiss leaves with the failure line; focus then moves to the next line or
  // the dock's toggle instead of the page.
  const failureFocus = useWorkerDockFailureFocusHandoff()
  const owner = useWorkerDockOwnerActions(target, feed.party, controlledWorkerIdentities, stopBlock)
  const { failure } = owner
  // A cached detail can lag its identity: its reason belongs only to the settlement that detail
  // came with. Clicking an already-expanded row collapses it without another host round-trip.
  const expandedDetail = useWorkerDockExpandedDetail({
    expanded: expandedHere,
    target,
    opensChats: opensWorkers,
    resolveRow: (id) => {
      const row = controlledWorkerRows.get(id)
      return row
        ? { row, reasonCurrent: feed.rows.get(id)?.settlement === row.settlement }
        : undefined
    }
  })
  // An attempt that ends with no failure line (it succeeded, or was dismissed) hands focus to no
  // line: a later, unrelated failure must not take it.
  const attemptOpen = Boolean(failure) || owner.pending.size > 0
  useEffect(() => {
    if (!attemptOpen) {
      failureFocus.release()
    }
  }, [attemptOpen, failureFocus])
  return (
    <WorkerDockFeedLossesContext.Provider value={feed.readLosses}>
      <WorkerDockMoveContext.Provider value={owner.move}>
        <WorkerDockStartContext.Provider value={owner.start}>
          <NativeChatBackgroundTasksStatus
            isVisible={props.isVisible}
            sessionId={props.sessionId}
            workerRows={controlledWorkerRows}
            workerIdentities={controlledWorkerIdentities}
            onOpenWorker={expandedDetail.openOrToggle}
            expandedWorkerDetail={expandedDetail.active}
            onWorkerAction={owner.action}
            onClearAll={owner.clearAll}
            loadWindow={feed.loadWindow}
            elsewhere={elsewhere}
            onOpenElsewhere={elsewhereOpen}
            incomplete={backgroundTasks.incomplete}
            unavailable={!feed.available && !feed.retryingInitialStartup}
            tasks={backgroundTasks.tasks}
            settledTasks={backgroundTasks.settledTasks}
            {...(childViews ? { childViews, childRowContext } : {})}
            lastSendAt={backgroundTasks.lastSendAt}
            indicatorActive={backgroundTasks.isMonitoring}
            supportsTaskStop={backgroundTasks.supportsStop}
            offersStopAll={backgroundTasks.offersStopAll}
            stoppingTaskIds={new Set([...stop.stoppingTaskIds, ...owner.pending])}
            stoppingAll={stop.stoppingAll}
            expanded={expandedHere}
            onExpandedChange={(value) => {
              if (!value) {
                expandedDetail.clear()
              }
              setExpanded({ sessionId: props.sessionId, expanded: value })
            }}
            onStop={stop.onStop}
            currentAgentId={props.currentAgentId ?? null}
            onShowAgent={(providerId) => openNativeChatSubagent(props.paneKey, providerId)}
            onShowWorkflowAgent={(agentId) =>
              openNativeChatSubagent(props.paneKey, workflowAgentViewId(agentId))
            }
            onShowProviderDetails={(row, opener) =>
              setProviderDetails({
                row,
                opener,
                owner: detailsOwner,
                pane: workerDockOpenerPane(opener)
              })
            }
          />
          {shownDetails ? (
            <Suspense fallback={null}>
              <WorkerDockProviderDetailsDialog
                row={shownDetails.row}
                childViews={childViews}
                opener={shownDetails.opener}
                openerPane={shownDetails.pane}
                sessionId={props.sessionId}
                target={target}
                onClose={() => setProviderDetails(null)}
              />
            </Suspense>
          ) : null}
          {failure ? (
            <WorkerDockFailureStrip
              key={`${failure.message}\0${failure.retry ? 'retry' : 'final'}`}
              failure={failure}
              onDismiss={owner.dismissFailure}
              focusHandoff={failureFocus}
            />
          ) : null}
        </WorkerDockStartContext.Provider>
      </WorkerDockMoveContext.Provider>
    </WorkerDockFeedLossesContext.Provider>
  )
}

const LOCAL: RuntimeClientTarget = { kind: 'local' }

/** The host's owner check passes a paired client only when its handshake says it is a person's. */
function pairedHostCountsThisClientAsPerson(): boolean {
  return pairedHostClientCapabilities().includes(ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY)
}

/** The identity is the current lifecycle; a cached detail can lag it (a metadata-only update
 *  moves the identity alone). The row shows, and Stop is checked against, the identity's state. */
function withCurrentLifecycle(
  detail: WorkerDockRowView,
  current: WorkerDockSnapshot['identities'][number] | undefined
): WorkerDockRowView {
  if (
    !current ||
    current.dispatchId !== detail.dispatchId ||
    (current.state === detail.state &&
      current.settlement === detail.settlement &&
      current.changedAt === detail.changedAt &&
      current.ownerActionsAvailable === detail.ownerActionsAvailable)
  ) {
    return detail
  }
  return {
    ...detail,
    state: current.state,
    changedAt: current.changedAt,
    settlement: current.settlement,
    ownerActionsAvailable: current.ownerActionsAvailable
  }
}

/** An open approval labels a worker as waiting on you only while it is unsettled and not already
 *  stopping, so the label never hides that state or re-enables its Stop. */
function approvalLabels(row: { state: WorkerDockRowView['state'] }, settled: boolean): boolean {
  return !settled && row.state !== 'stopping'
}
