import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { TaskRow } from './orchestration-records'

export type WorkerVerification = {
  status: 'passed' | 'failed'
  exitCode: number | null
  outputTail: string
}

// Older builds of this branch stored receipts in a separate table.
export const MIGRATE_WORKER_VERIFICATION_SQL = `
CREATE TABLE IF NOT EXISTS worker_task_verification (
  task_id TEXT PRIMARY KEY,
  dispatch_id TEXT,
  status TEXT,
  exit_code INTEGER,
  output_tail TEXT NOT NULL DEFAULT '',
  failed_checks INTEGER NOT NULL DEFAULT 0
);
UPDATE tasks SET verification_receipt = json_object(
    'dispatchId', v.dispatch_id, 'status', v.status, 'exitCode', v.exit_code,
    'outputTail', v.output_tail, 'failedChecks', v.failed_checks
  )
FROM worker_task_verification v
WHERE tasks.id = v.task_id AND v.dispatch_id IS NOT NULL AND v.status IS NOT NULL;
DROP TRIGGER IF EXISTS trg_tasks_require_worker_verification;
DROP TRIGGER IF EXISTS trg_tasks_reset_worker_verification;
DROP TRIGGER IF EXISTS trg_tasks_delete_worker_verification;
`

export const WORKER_VERIFICATION_SCHEMA_SQL = `
CREATE TRIGGER IF NOT EXISTS trg_tasks_require_worker_verification
BEFORE UPDATE OF status ON tasks
WHEN NEW.status = 'completed' AND OLD.status <> 'completed'
  AND OLD.verify_command IS NOT NULL
  AND json_extract(NEW.verification_receipt, '$.status') IS NOT 'passed'
BEGIN
  SELECT RAISE(ABORT, 'Task requires passing worker verification');
END;

CREATE TRIGGER IF NOT EXISTS trg_tasks_reset_worker_verification
AFTER UPDATE OF status ON tasks
WHEN NEW.status = 'dispatched' AND OLD.status IN ('ready', 'pending', 'failed', 'completed')
  AND OLD.verification_receipt IS NOT NULL
BEGIN
  UPDATE tasks SET verification_receipt = NULL WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_remote_report_verification_rejection
AFTER UPDATE OF payload ON messages
WHEN NEW.type = 'worker_done' AND NEW.payload IS NOT OLD.payload
  AND CASE WHEN json_valid(NEW.payload)
    THEN json_extract(NEW.payload, '$._orcaLifecycleRejection.code') = 'verification_failed' ELSE 0 END
BEGIN
  UPDATE remote_dispatches SET last_report = (
    SELECT m.subject FROM messages m
    JOIN message_dispatch_provenance p ON m.id = p.message_id
    WHERE p.dispatch_id = remote_dispatches.dispatch_id AND m.to_handle = NEW.to_handle
      AND m.type = 'worker_done'
      AND CASE WHEN json_valid(m.payload)
        THEN json_extract(m.payload, '$._orcaLifecycleRejection.code') IS NULL ELSE 1 END
    ORDER BY m.sequence DESC LIMIT 1
  ) WHERE dispatch_id = (SELECT dispatch_id FROM message_dispatch_provenance WHERE message_id = NEW.id)
    AND NEW.to_handle = 'run:' || run_id;
END;
`

export type WorkerVerificationReceipt = WorkerVerification & {
  dispatchId: string
  failedChecks: number
}

const VerificationForDispatch = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string(),
    status: z.enum(['passed', 'failed']),
    exitCode: z.number().int().nullable(),
    outputTail: z.string().max(4_096)
  })
)

const VerificationReceipt = lazyZodSchema(() =>
  VerificationForDispatch.extend({ failedChecks: z.number().int().nonnegative() })
)

export function taskVerificationReceipt(
  task: Pick<TaskRow, 'verification_receipt'>
): WorkerVerificationReceipt | undefined {
  if (!task.verification_receipt) {
    return undefined
  }
  try {
    return VerificationReceipt.safeParse(JSON.parse(task.verification_receipt)).data
  } catch {
    return undefined
  }
}

export function nextVerificationReceipt(
  task: Pick<TaskRow, 'verification_receipt'>,
  dispatchId: string,
  outcome: WorkerVerification
): WorkerVerificationReceipt {
  const previous = taskVerificationReceipt(task)
  const priorFailures = previous?.dispatchId === dispatchId ? previous.failedChecks : 0
  return {
    ...outcome,
    dispatchId,
    failedChecks: priorFailures + Number(outcome.status === 'failed')
  }
}

const VerifiedReport = lazyZodSchema(() =>
  z.object({
    messageId: z.string().optional(),
    verification: VerificationForDispatch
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
