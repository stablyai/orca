import { z } from 'zod'
import type { OrchestrationDb } from './db/orchestration-db'
import type { HwRunReceipt } from './hw-run-admission'
import { hasLifecycleAuthority } from './workers/lifecycle/lifecycle-reconciliation'
import { workerReportObservation } from './workers/reports/worker-report-observation'

const outcome = z.lazy(() => z.enum(['succeeded', 'failed']))
const reportSchema = z.lazy(() =>
  z.object({
    provenance: z.literal('worker_report'),
    outcome,
    messageId: z.string().min(1).max(128),
    reportedBy: z.string(),
    completedBy: z.string(),
    body: z.string().nullable()
  })
)
const payloadSchema = z.lazy(() =>
  z.object({
    taskId: z.string(),
    dispatchId: z.string(),
    outcome,
    _orcaLifecycleRejection: z.undefined().optional()
  })
)

function parseRowJson<T>(schema: z.ZodType<T>, raw: string | null): T | undefined {
  if (raw === null) {
    return undefined
  }
  try {
    return schema.safeParse(JSON.parse(raw)).data
  } catch {
    return undefined
  }
}

function projectReportBody(body: string): Record<string, string> {
  let text = ''
  let bytes = 0
  for (const character of body) {
    const code = character.charCodeAt(0)
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)) {
      continue
    }
    bytes += Buffer.byteLength(character)
    if (bytes > 3500) {
      return { result_text: text, result_truncated: 'true' }
    }
    text += character
  }
  return { result_text: text, result_truncated: 'false' }
}

export function requireHwRunWorker(db: OrchestrationDb, receipt: HwRunReceipt) {
  const dispatch = db.getDispatchContextById(receipt.dispatchId)
  const task = db.getTask(receipt.taskId)
  const worker = db.getWorkerDispatch(receipt.dispatchId)
  if (
    !dispatch ||
    dispatch.run_id !== receipt.runId ||
    dispatch.task_id !== receipt.taskId ||
    !task ||
    task.run_id !== receipt.runId ||
    !worker
  ) {
    throw new Error('HW-run receipt does not identify a native worker.')
  }
  return { dispatch, task, worker }
}

export function readHwRunJob(
  db: OrchestrationDb,
  op: 'status' | 'result',
  receipt: HwRunReceipt
): Record<string, string> {
  const { dispatch, task, worker } = requireHwRunWorker(db, receipt)
  if (op === 'status') {
    const stage = /^[a-z_]{1,48}$/.test(worker.stage) ? worker.stage : 'not_reported'
    return { state: worker.state, stage, dispatch_status: dispatch.status }
  }
  const report = parseRowJson(reportSchema, task.result)
  const message = report && db.getMessageById(report.messageId)
  if (
    !report ||
    !message ||
    message.type !== 'worker_done' ||
    message.run_id !== receipt.runId ||
    message.to_handle !== `run:${receipt.runId}` ||
    !hasLifecycleAuthority(dispatch, message) ||
    message.from_handle !== report.reportedBy ||
    message.from_handle !== report.completedBy ||
    message.body !== report.body
  ) {
    return { state: 'not_reported' }
  }
  const payload = parseRowJson(payloadSchema, message.payload)
  const observation = workerReportObservation(message)
  const accepted =
    payload?.taskId === receipt.taskId &&
    payload.dispatchId === receipt.dispatchId &&
    payload.outcome === report.outcome &&
    db
      .getAttemptObservationFacts(receipt.dispatchId)
      .some(
        (fact) =>
          fact.id === observation.id &&
          fact.authorityId === observation.authorityId &&
          fact.authorityClock === 'home' &&
          fact.facet === 'worker_report' &&
          fact.payload.status === 'accepted' &&
          fact.payload.outcome === report.outcome &&
          fact.payload.reportId === observation.id
      )
  if (!accepted) {
    return { state: 'not_reported' }
  }
  return {
    state: 'worker_reported',
    outcome: report.outcome,
    ...(message.body === null ? {} : projectReportBody(message.body))
  }
}
