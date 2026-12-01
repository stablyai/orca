import type { MessageRow, WorkerReportOutcome } from '../../db/orchestration-records'

export function workerReportObservation(msg: Pick<MessageRow, 'id' | 'run_id' | 'created_at'>): {
  id: string
  authorityId: string
  homeReceivedAt: number
} {
  return {
    id: `worker_report:${msg.id}`,
    authorityId: `run_home:${msg.run_id}`,
    homeReceivedAt: Date.parse(msg.created_at)
  }
}

export function workerReportResult(report: {
  id: string
  from: string
  subject: string
  body: string | null
  outcome: WorkerReportOutcome
  filesModified?: string[]
  reportPath?: string | null
}): string {
  return JSON.stringify({
    provenance: 'worker_report',
    outcome: report.outcome,
    messageId: report.id,
    reportedBy: report.from,
    subject: report.subject,
    body: report.body,
    completedBy: report.from,
    filesModified: report.filesModified ?? [],
    reportPath: report.reportPath ?? null,
    completedAt: new Date().toISOString()
  })
}
