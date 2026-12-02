import type { FleetModelWait } from '../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type {
  RemoteOwnedWorkerMail,
  RemoteOwnedWorkerState
} from '../../../../../shared/orchestration/remote-owned-wire'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { exposeUtcTimestamp } from '../../db/utc-timestamp'

/** Workers whose model or root tool went quiet past its limit, as worker-show and worker-list show
 *  them. In memory only: after a restart a worker reads as plain working until its watch sees the
 *  silence again. Owners clear their own entry via the returned disposer on activity or teardown;
 *  reads only project the map without side effects. */
const stalls = new Map<string, FleetModelWait>()

export function recordWorkerModelWaitStall(dispatchId: string, stall: FleetModelWait): () => void {
  const entry = { ...stall }
  stalls.set(dispatchId, entry)
  return () => {
    if (stalls.get(dispatchId) === entry) {
      stalls.delete(dispatchId)
    }
  }
}

export function clearWorkerModelWaitStall(dispatchId: string): void {
  stalls.delete(dispatchId)
}

export function workerModelWaitStallCount(): number {
  return stalls.size
}

/** The worker's current stall, or undefined once output resumed, its turn ended, or it was never seen. */
export function readWorkerModelWaitStall(dispatchId: string): FleetModelWait | undefined {
  const entry = stalls.get(dispatchId)
  if (!entry) {
    return undefined
  }
  return { ...entry }
}

type QuietReport = { since: number; reportedAt: number; toolName?: string }
export type RemoteQuietReport = QuietReport & { conversationId: string; taskId: string }
const pendingOwnerChecks = new WeakSet<RemoteQuietReport>()

function quietReportActive(record: RemoteDispatchRow | undefined): record is RemoteDispatchRow {
  return (
    !!record &&
    record.status === 'dispatched' &&
    !record.task_settled_here &&
    !isRemoteDispatchTerminal(record)
  )
}

function parseRemoteQuietReport(payload: string | null): QuietReport | undefined {
  try {
    const value: unknown = JSON.parse(payload ?? 'null')
    if (
      value &&
      typeof value === 'object' &&
      'modelWait' in value &&
      value.modelWait === 'tool-quiet' &&
      'modelWaitSince' in value &&
      typeof value.modelWaitSince === 'number' &&
      value.modelWaitSince >= 0 &&
      value.modelWaitSince <= 8.64e15 &&
      'modelWaitReportedAt' in value &&
      typeof value.modelWaitReportedAt === 'number' &&
      Number.isFinite(value.modelWaitReportedAt)
    ) {
      const toolName =
        'toolName' in value && typeof value.toolName === 'string'
          ? value.toolName.slice(0, 300)
          : undefined
      return { since: value.modelWaitSince, reportedAt: value.modelWaitReportedAt, toolName }
    }
  } catch {
    // Other worker mail need not carry a structured model-wait payload.
  }
  return undefined
}

/** Project the committed mail once, for the lifetime of the active remote Dispatch. */
export function observeImportedRemoteQuietReport(
  db: OrchestrationDb,
  mail: RemoteOwnedWorkerMail,
  record: RemoteDispatchRow | undefined
): void {
  const id = mail.dispatchId
  if (
    !id ||
    !mail.taskId ||
    (mail.message.type !== 'escalation' && mail.message.type !== 'worker_done')
  ) {
    return
  }
  const report =
    mail.message.type === 'escalation' && mail.id.startsWith('msg_stop_')
      ? parseRemoteQuietReport(mail.message.payload)
      : undefined
  const progressAt = report
    ? Date.parse(exposeUtcTimestamp(record?.progress_updated_at ?? null) ?? '')
    : Number.NaN
  if (report && quietReportActive(record) && !(progressAt > report.reportedAt)) {
    db.remoteQuietReports.set(id, {
      ...report,
      conversationId: record.conversation_id,
      taskId: record.task_id
    })
  } else {
    db.remoteQuietReports.delete(id)
  }
}

export function observeImportedRemoteQuietState(
  db: OrchestrationDb,
  state: RemoteOwnedWorkerState,
  conversationId: string
): void {
  const report = db.remoteQuietReports.get(state.dispatch.id)
  if (
    report?.conversationId === conversationId &&
    report.taskId === state.dispatch.taskId &&
    (!state.progress ||
      Date.parse(exposeUtcTimestamp(state.progress.updatedAt) ?? '') > report.reportedAt)
  ) {
    db.remoteQuietReports.delete(state.dispatch.id)
  }
}

/** A local stop, reset or re-pair can retire a Dispatch without importing its state. */
export function checkRemoteQuietReportOwner(db: OrchestrationDb, id: string): void {
  const report = db.remoteQuietReports.get(id)
  if (report && !pendingOwnerChecks.has(report)) {
    pendingOwnerChecks.add(report)
    queueMicrotask(() => {
      pendingOwnerChecks.delete(report)
      if (db.remoteQuietReports.get(id) !== report) {
        return
      }
      const record = getRemoteDispatch(db, id)
      if (
        !quietReportActive(record) ||
        getRemoteRunLink(db, record.conversation_id)?.state !== 'open'
      ) {
        db.remoteQuietReports.delete(id)
      }
    })
  }
}
