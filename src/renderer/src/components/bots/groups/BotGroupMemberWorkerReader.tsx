import { memo, useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useChatMemberLimits } from '@/lib/bots/use-bot-member-limit'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  ORCHESTRATION_PAIRED_WORKER_DOCK_OWNER_RUNTIME_CAPABILITY,
  ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { pairedHostClientCapabilities } from '@/runtime/rpc/targets/paired-host-client-capabilities'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import {
  useWorkerDockColdSeed,
  useWorkerDockFeed
} from '@/runtime/native-chat/orchestration/worker-dock-feed'
import { useNativeChatPinnedWorkerApprovals } from '../../native-chat/worker-approvals/native-chat-worker-approval-feed'
import { structuredSessionBackgroundTaskGroups } from '../../native-chat/tools/tasks/background-task-roster'
import {
  buildProviderCountIdentities,
  buildProviderDockRows
} from '../../native-chat/tools/tasks/background-task-dock-rows'
import { useStructuredSessionChildRowContext } from '../../native-chat/tools/tasks/use-structured-session-child-row-context'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { BotGroupMemberWorkerData } from './bot-group-worker-dock-merge'

function workerDockRowSettled(row: { state: string; settlement: string | null }): boolean {
  return (
    row.state === 'failed' ||
    row.state === 'saving' ||
    (row.state === 'unexpected' && Boolean(row.settlement))
  )
}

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

function approvalLabels(row: { state: WorkerDockRowView['state'] }, settled: boolean): boolean {
  return !settled && row.state !== 'stopping'
}

function pairedHostCountsThisClientAsPerson(): boolean {
  return pairedHostClientCapabilities().includes(ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY)
}

/** Subscribes to one local group member session's worker dock feed and provider background tasks,
 *  reporting its normalized snapshot up to `BotGroupWorkerDock`. */
export const BotGroupMemberWorkerReader = memo(function BotGroupMemberWorkerReader({
  target,
  sessionId,
  botName,
  session,
  isVisible,
  expanded,
  report
}: {
  target: RuntimeClientTarget
  sessionId: string
  botName: string
  session: BotGroupSession | undefined
  isVisible: boolean
  expanded: boolean
  report: (sessionId: string, data: BotGroupMemberWorkerData | null) => void
}): null {
  const t = useTranslate()
  const background = session?.backgroundTasks
  const workerDockPresence = background?.workerDock
  useWorkerDockColdSeed(target, sessionId, isVisible, workerDockPresence)
  const pairedOwnerActions = useRuntimeEnvironmentCapability(
    target.kind === 'environment' && pairedHostCountsThisClientAsPerson()
      ? target.environmentId
      : null,
    ORCHESTRATION_PAIRED_WORKER_DOCK_OWNER_RUNTIME_CAPABILITY
  )
  const memberReason = useChatMemberLimits(target, null).bot
  const ownerActionsAvailable = target.kind === 'local' || (pairedOwnerActions && !memberReason)
  const feed = useWorkerDockFeed(target, sessionId, isVisible, workerDockPresence, expanded)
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
          const projected =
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
          return [
            id,
            {
              ...projected,
              ownerActionsAvailable: ownerActionsAvailable && projected.ownerActionsAvailable
            }
          ]
        })
      ),
    [feed.rows, identityById, feed.available, openApprovals, ownerActionsAvailable]
  )
  const workerIdentities = useMemo(
    () =>
      (feed.snapshot?.identities ?? []).map((row) => {
        const settled = workerDockRowSettled(row)
        const prompt = approvalLabels(row, settled) ? openApprovals.get(row.dispatchId) : undefined
        const projected =
          !feed.available && !settled
            ? { ...row, state: 'unavailable' as const, changedAt: null }
            : prompt
              ? {
                  ...row,
                  state: 'needs-you' as const,
                  changedAt: Date.parse(prompt.askedAt ?? prompt.at)
                }
              : row
        return {
          ...projected,
          ownerActionsAvailable: ownerActionsAvailable && projected.ownerActionsAvailable
        }
      }),
    [feed.snapshot?.identities, feed.available, openApprovals, ownerActionsAvailable]
  )
  const childViews = useMemo(() => {
    const children = background?.children
    const finishedRuns = background?.finishedRuns
    return finishedRuns?.length ? [...(children ?? []), ...finishedRuns] : children
  }, [background?.children, background?.finishedRuns])
  const childRowContext = useStructuredSessionChildRowContext(
    chatPaneKey(sessionId),
    isVisible && Boolean(background?.show && background?.children?.length)
  )
  const taskGroups = useMemo(
    () =>
      background
        ? structuredSessionBackgroundTaskGroups(
            background.tasks,
            background.settledTasks,
            childViews,
            childRowContext
          )
        : [],
    [background, childViews, childRowContext]
  )
  const providerRows = useMemo(
    () =>
      background
        ? buildProviderDockRows({
            groups: taskGroups,
            childViews,
            childRowContext,
            lastSendAt: background.lastSendAt,
            sessionId,
            supportsTaskStop: background.supportsStop,
            t
          })
        : [],
    [background, taskGroups, childViews, childRowContext, sessionId, t]
  )
  const providerCountIdentities = useMemo(
    () =>
      background
        ? buildProviderCountIdentities(
            taskGroups,
            childViews,
            background.lastSendAt,
            `${sessionId}:`
          )
        : [],
    [background, taskGroups, childViews, sessionId]
  )
  const elsewhere = useMemo(
    () => (feed.available ? (feed.snapshot?.elsewhere ?? []) : []),
    [feed.available, feed.snapshot?.elsewhere]
  )
  const data = useMemo<BotGroupMemberWorkerData>(
    () => ({
      sessionId,
      botName,
      party: feed.party,
      available: feed.available,
      hasWorkerDockOpen: Boolean(workerDockPresence?.open),
      incomplete: Boolean(background?.incomplete),
      offersStopAll: Boolean(background?.offersStopAll),
      workerRows,
      workerIdentities,
      providerRows,
      providerCountIdentities,
      elsewhere,
      loadWindow: feed.loadWindow,
      readLosses: feed.readLosses,
      stopBackgroundTask: session?.stopBackgroundTask
    }),
    [
      sessionId,
      botName,
      feed.party,
      feed.available,
      feed.loadWindow,
      feed.readLosses,
      workerDockPresence?.open,
      background?.incomplete,
      background?.offersStopAll,
      workerRows,
      workerIdentities,
      providerRows,
      providerCountIdentities,
      elsewhere,
      session?.stopBackgroundTask
    ]
  )
  useEffect(() => {
    report(sessionId, data)
  }, [report, sessionId, data])
  useEffect(() => () => report(sessionId, null), [report, sessionId])
  return null
})
