import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../shared/schema/lazy-zod-schema'
import { ellipsizeCodeUnits } from '../../../../../../../shared/text/surrogate-safe-text-slice'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import { parseRecordedWorkerLaunchOptions } from '../start/launch/recorded-worker-launch-options'

const EARLIER_WORK_CLIP = 2_000

const WorkerReport = lazyZodSchema(() =>
  z.looseObject({
    outcome: z.string().optional(),
    subject: z.string().optional(),
    body: z.string().optional()
  })
)

function parseJson(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** The agent and launch choices the worker first started with, for a fresh start of the same kind. */
export function parseStartOptions(raw: string): {
  agent?: string
  model?: string
  effort?: string
  account?: string
  accountEmail?: string
} {
  const parsed = parseRecordedWorkerLaunchOptions(raw)
  return {
    agent: isTuiAgent(parsed.agent) ? parsed.agent : undefined,
    model: parsed.model,
    effort: parsed.effort,
    account: parsed.account,
    accountEmail: parsed.accountEmail
  }
}

/** A resumed conversation lives in the Claude account its worker started on. */
export function workerStartAccount(
  db: OrchestrationDb | null,
  dispatchId: string
): string | undefined {
  const startOptions = db?.workerDispatches.getWorkerDispatch(dispatchId)?.start_options
  return startOptions ? parseStartOptions(startOptions).account : undefined
}

/** The earlier task and report, for a fresh agent that cannot reopen the conversation. */
export function earlierWork(db: OrchestrationDb, latest: DispatchContextRow): string {
  const task = db.tasks.getTask(latest.task_id)
  const lines = ['Earlier work on this worker (its conversation could not be reopened):']
  if (task) {
    lines.push(`Earlier task: ${ellipsizeCodeUnits(task.spec, EARLIER_WORK_CLIP)}`)
  }
  const report = WorkerReport.safeParse(parseJson(task?.result ?? null))
  if (report.success) {
    const text = [report.data.subject, report.data.body].filter(Boolean).join(' — ')
    lines.push(
      `Its report (${report.data.outcome ?? 'unknown'}): ${ellipsizeCodeUnits(text, EARLIER_WORK_CLIP)}`
    )
  }
  return lines.join('\n')
}
