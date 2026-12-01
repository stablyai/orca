import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import type {
  OrchestrationCrewRow,
  OrchestrationWorkerApprovalEntry,
  OrchestrationWorkerApprovalsFrame
} from '../../../../shared/orchestration/orchestration-crew'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../shared/orchestration/orchestration-task-display'
import { peekOpenedAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-slot'
import { getPublishedHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeWithCrewOperations } from '../../workspaces/persisted-surfaces/crew-operations'
import {
  conversationRecordReader,
  createLineageRunningSessionResolver
} from '../addressing/session-lineage/structured-session-lineage'
import { workerDockSourceOfSession } from '../dock/worker-dock-source'
import {
  readApprovalWorkerDispatches,
  readCrewApprovals,
  type ApprovalWorkerDispatchRow,
  type WorkerApprovalReportRow
} from './crew-query'
import { subscribeWorkerApprovals } from './worker-approval-stream'

function buildApprovalEntries(
  runtime: OrcaRuntimeWithCrewOperations,
  rows: readonly WorkerApprovalReportRow[]
): OrchestrationWorkerApprovalEntry[] {
  const host = runtime.getCrewReadModelHost()
  const db = host.getOrchestrationDb()
  if (!db || rows.length === 0) {
    return []
  }
  const dispatchIds = [...new Set(rows.map((row) => row.approval.worker.dispatchId))]
  const dispatches = readApprovalWorkerDispatches(db, dispatchIds)
  const store = peekOpenedAgentSessionRecordStore()
  const records = store ? conversationRecordReader(store) : null
  const runningSession = createLineageRunningSessionResolver(records)
  const hostKey = getPublishedHostDescriptor(host.runtimeId)?.installationId ?? host.runtimeId
  const name = host.orchestrationSenderNames.captureCrewInputs()
  const workersByDispatchId = new Map<string, Omit<OrchestrationCrewRow, 'approvals'>>()

  const workerFor = (
    dispatchId: string,
    fallbackHandle: string
  ): Omit<OrchestrationCrewRow, 'approvals'> => {
    const cached = workersByDispatchId.get(dispatchId)
    if (cached) {
      return cached
    }
    const dispatch: ApprovalWorkerDispatchRow | undefined = dispatches.get(dispatchId)
    const display =
      typeof dispatch?.spec === 'string'
        ? buildOrchestrationTaskDisplayMetadata({
            spec: dispatch.spec,
            taskTitle: dispatch.task_title,
            displayName: dispatch.display_name
          })
        : { taskTitle: '', displayName: '' }
    const title = display.taskTitle || display.displayName
    const rawOrcaSessionId = dispatch?.assignee_orca_session_id ?? null
    const orcaSessionId =
      rawOrcaSessionId && isOrcaSessionId(rawOrcaSessionId) ? rawOrcaSessionId : null
    const rawHandle = dispatch?.assignee_handle ?? (orcaSessionId ? null : fallbackHandle)
    const liveTerminalHandle =
      !dispatch?.host_label && rawHandle?.startsWith('term_') && host.isLiveTerminalHandle(rawHandle)
        ? rawHandle
        : null
    const live = orcaSessionId ? runningSession(orcaSessionId) : null
    const partyAddress = orcaSessionId
      ? formatOrcaSessionAddress(orcaSessionId)
      : (liveTerminalHandle ?? `dispatch:${dispatchId}`)
    const resolvedName = name(
      { address: partyAddress, orcaSessionId, terminalHandle: liveTerminalHandle },
      dispatch ? { dispatchId: dispatch.id, taskTitle: title } : undefined,
      records
    )
    const worker: Omit<OrchestrationCrewRow, 'approvals'> = {
      partyKey: JSON.stringify([hostKey, partyAddress]),
      role: 'worker',
      label: resolvedName || title || 'Agent',
      agentKind: live?.kind === 'here' ? live.record.provider : (dispatch?.agent ?? 'Agent'),
      status: dispatch
        ? ['pending', 'dispatched'].includes(dispatch.status)
          ? 'working'
          : 'done'
        : 'unknown',
      ...(title && dispatch ? { task: { title, state: dispatch.task_status } } : {}),
      ...(dispatch?.stage && !['accepted', 'ready'].includes(dispatch.stage)
        ? { progress: dispatch.stage.replaceAll('_', ' ') }
        : {}),
      ...(dispatch?.host_label ? { hostLabel: dispatch.host_label } : {})
    }
    if (live?.kind === 'here') {
      worker.openTarget = {
        kind: 'chat',
        sessionId: live.sessionId,
        worktreeId: live.record.location.workspaceId
      }
    } else if (liveTerminalHandle) {
      worker.openTarget = { kind: 'terminal', handle: liveTerminalHandle }
    } else if (dispatch && !dispatch.host_label) {
      worker.openTarget = { kind: 'dispatch', address: `dispatch:${dispatch.id}` }
    }
    workersByDispatchId.set(dispatchId, worker)
    return worker
  }

  return rows
    .map((row) => ({
      ...row,
      worker: workerFor(row.approval.worker.dispatchId, row.approval.worker.handle)
    }))
    .sort((a, b) => (a.askedAt ?? a.at).localeCompare(b.askedAt ?? b.at))
}

/** A chat coordinator's worker approvals: its own mailbox and its Runs', read only on their changes. */
export function subscribeOrchestrationWorkerApprovals(
  runtime: OrcaRuntimeWithCrewOperations,
  party: string,
  emit: (frame: OrchestrationWorkerApprovalsFrame) => void
): () => void {
  const host = runtime.getCrewReadModelHost()
  const parsed = parseOrcaSessionAddress(party)
  return subscribeWorkerApprovals(
    {
      mailboxes: () => {
        const db = host.getOrchestrationDb()
        // Workers address a cleared chat (a bot's Home Chat) at its /clear root.
        const orcaSessionId = parsed && workerDockSourceOfSession(parsed)
        return db && orcaSessionId && isOrcaSessionId(orcaSessionId)
          ? [
              ...new Set([party, formatOrcaSessionAddress(orcaSessionId)]),
              ...db
                .runsBoundToCoordinator({ orcaSessionId, paneKey: null, terminalHandle: null })
                .map((run) => `run:${run.id}`)
            ]
          : []
      },
      approvals: (mailboxes) => {
        const db = host.getOrchestrationDb()
        return db ? readCrewApprovals(db, mailboxes) : []
      },
      entries: (rows) => buildApprovalEntries(runtime, rows),
      // Terminal identity notices (every agent status or title change) say nothing about approvals.
      watch: host.orchestrationDbChanges.subscribe
    },
    emit
  )
}
