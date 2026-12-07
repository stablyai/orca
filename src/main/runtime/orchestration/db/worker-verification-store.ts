import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationDb } from './orchestration-db'

export type WorkerVerification = {
  status: 'passed' | 'failed'
  exitCode: number | null
  outputTail: string
}

export const WORKER_VERIFICATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_task_verification (
  task_id TEXT PRIMARY KEY,
  dispatch_id TEXT,
  status TEXT CHECK (status IN ('passed', 'failed')),
  exit_code INTEGER,
  output_tail TEXT NOT NULL DEFAULT '',
  failed_checks INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER IF NOT EXISTS trg_tasks_delete_worker_verification
AFTER DELETE ON tasks
BEGIN
  DELETE FROM worker_task_verification WHERE task_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_tasks_require_worker_verification
BEFORE UPDATE OF status ON tasks
WHEN NEW.status = 'completed' AND OLD.status <> 'completed'
  AND OLD.verify_command IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM worker_task_verification
    WHERE task_id = OLD.id AND status = 'passed')
BEGIN
  SELECT RAISE(ABORT, 'Task requires passing worker verification');
END;

CREATE TRIGGER IF NOT EXISTS trg_tasks_reset_worker_verification
AFTER UPDATE OF status ON tasks
WHEN NEW.status = 'dispatched' AND OLD.status IN ('ready', 'pending', 'failed', 'completed')
BEGIN
  UPDATE worker_task_verification
  SET dispatch_id = NULL, status = NULL, exit_code = NULL, output_tail = '', failed_checks = 0
  WHERE task_id = NEW.id AND dispatch_id IS NOT NULL;
END;
`

type WorkerVerificationRow = Omit<WorkerVerification, 'status'> & {
  command: string
  dispatchId: string | null
  status: WorkerVerification['status'] | null
  failedChecks: number
}

const VERIFICATION_COLUMNS = `t.verify_command AS command, v.dispatch_id AS dispatchId,
  v.status AS status, v.exit_code AS exitCode, coalesce(v.output_tail, '') AS outputTail,
  coalesce(v.failed_checks, 0) AS failedChecks`

export function listWorkerVerifications(
  db: OrchestrationDb,
  runId: string
): Map<string, WorkerVerificationRow> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The SELECT lists the stored verification fields.
  const rows = db.db
    .prepare(
      `SELECT t.id AS taskId, ${VERIFICATION_COLUMNS}
     FROM tasks t LEFT JOIN worker_task_verification v ON t.id = v.task_id
     WHERE t.run_id = ? AND t.verify_command IS NOT NULL`
    )
    .all(runId) as (WorkerVerificationRow & { taskId: string })[]
  return new Map(rows.map(({ taskId, ...row }) => [taskId, row]))
}

export function getWorkerVerification(db: OrchestrationDb, taskId: string) {
  const row = db.db
    .prepare(`SELECT ${VERIFICATION_COLUMNS} FROM tasks t
     LEFT JOIN worker_task_verification v ON t.id = v.task_id
     WHERE t.id = ? AND t.verify_command IS NOT NULL`)
    .get(taskId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The SELECT lists the stored verification fields.
  return row as WorkerVerificationRow | undefined
}

export function recordWorkerVerification(
  db: OrchestrationDb,
  taskId: string,
  dispatchId: string,
  verification: WorkerVerification,
  authoritativeFailedChecks?: number
): void {
  db.db
    .prepare(
      `INSERT INTO worker_task_verification
         (task_id, dispatch_id, status, exit_code, output_tail, failed_checks)
       VALUES (?, ?, ?, ?, ?, coalesce(?, CASE WHEN ? = 'failed' THEN 1 ELSE 0 END))
       ON CONFLICT(task_id) DO UPDATE SET
         failed_checks = CASE
           WHEN ? IS NOT NULL THEN excluded.failed_checks
           WHEN excluded.status = 'failed' AND dispatch_id = excluded.dispatch_id THEN failed_checks + 1
           ELSE excluded.failed_checks
         END,
         dispatch_id = excluded.dispatch_id, status = excluded.status,
         exit_code = excluded.exit_code, output_tail = excluded.output_tail`
    )
    .run(
      taskId,
      dispatchId,
      verification.status,
      verification.exitCode,
      verification.outputTail,
      authoritativeFailedChecks ?? null,
      verification.status,
      authoritativeFailedChecks ?? null
    )
}

const VerifiedReport = lazyZodSchema(() =>
  z.object({
    messageId: z.string().optional(),
    verification: z.object({
      dispatchId: z.string(),
      status: z.enum(['passed', 'failed']),
      exitCode: z.number().int().nullable(),
      outputTail: z.string().max(4_096)
    })
  })
)

export function readWorkerVerification(
  result: string,
  dispatchId: string,
  messageId?: string
): WorkerVerification | undefined {
  try {
    const resultData = VerifiedReport.safeParse(JSON.parse(result))
    if (
      !resultData.success ||
      (messageId !== undefined && resultData.data.messageId !== messageId)
    ) {
      return undefined
    }
    const { verification } = resultData.data
    if (
      verification.dispatchId !== dispatchId ||
      (verification.status === 'passed' && verification.exitCode !== 0)
    ) {
      return undefined
    }
    return {
      status: verification.status,
      exitCode: verification.exitCode,
      outputTail: verification.outputTail
    }
  } catch {
    return undefined
  }
}
