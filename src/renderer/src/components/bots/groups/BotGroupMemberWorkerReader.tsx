import { memo, useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  workerDockClearable,
  type WorkerDockSnapshot
} from '#shared/orchestration/dock/worker-dock'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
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

/** A finished failure stays in the feed until it is cleared, which this dock does not offer. */
function awaitsClear(row: {
  state: WorkerDockRowView['state']
  settlement: string | null
}): boolean {
  return workerDockClearable({ state: row.state, settlement: row.settlement })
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
  const { workerRows, workerIdentities } = useMemo(() => {
    const project = <T extends WorkerDockSnapshot['identities'][number] | WorkerDockRowView>(
      row: T
    ): T => {
      if (row.state === 'saving' || row.state === 'failed') {
        return row
      }
      if (!feed.available) {
        return { ...row, state: 'unavailable', changedAt: null }
      }
      const prompt = row.state === 'stopping' ? undefined : openApprovals.get(row.dispatchId)
      return prompt
        ? {
            ...row,
            state: 'needs-you',
            changedAt: Date.parse(prompt.askedAt ?? prompt.at),
            question: prompt.approval.summary.title
          }
        : row
    }
    const rows = new Map<string, WorkerDockRowView>()
    for (const [id, detail] of feed.rows) {
      const row = withCurrentLifecycle(detail, identityById.get(id))
      if (!awaitsClear(row)) {
        rows.set(id, { ...project(row), stoppable: false })
      }
    }
    return {
      workerRows: rows,
      workerIdentities: [...identityById.values()].filter((row) => !awaitsClear(row)).map(project)
    }
  }, [feed.rows, identityById, feed.available, openApprovals])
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
            supportsTaskStop: false,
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
      available: feed.available,
      hasWorkerDockOpen: Boolean(workerDockPresence?.open),
      incomplete: Boolean(background?.incomplete),
      workerRows,
      workerIdentities,
      providerRows,
      providerCountIdentities,
      elsewhere,
      loadWindow: feed.loadWindow
    }),
    [
      sessionId,
      botName,
      feed.available,
      feed.loadWindow,
      workerDockPresence?.open,
      background?.incomplete,
      workerRows,
      workerIdentities,
      providerRows,
      providerCountIdentities,
      elsewhere
    ]
  )
  useEffect(() => {
    report(sessionId, data)
  }, [report, sessionId, data])
  useEffect(() => () => report(sessionId, null), [report, sessionId])
  return null
})
