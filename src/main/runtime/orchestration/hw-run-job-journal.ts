import { createHash } from 'node:crypto'
import type Database from '../../sqlite/sync-database'
import type { HwRunPrincipal, HwRunReceipt } from './hw-run-admission'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS hw_run_job_journal (
  job_id TEXT PRIMARY KEY NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  project_ref TEXT NOT NULL,
  request_key TEXT NOT NULL,
  digest TEXT NOT NULL,
  run_id TEXT UNIQUE,
  task_id TEXT UNIQUE,
  dispatch_id TEXT UNIQUE,
  recipient_key TEXT,
  UNIQUE(issuer, subject, request_key),
  CHECK((run_id IS NULL AND task_id IS NULL AND dispatch_id IS NULL) OR
        (run_id IS NOT NULL AND task_id IS NOT NULL AND dispatch_id IS NOT NULL))
) STRICT;
`
const nativeId = /^[A-Za-z0-9_-]{1,80}$/

type Launch = {
  actor: HwRunPrincipal
  jobId: string
  projectRef: string
  requestKey: string
  description: string
}

function receiptFrom(row: Record<string, unknown> | undefined): HwRunReceipt | undefined {
  if (
    typeof row?.run_id === 'string' &&
    typeof row.task_id === 'string' &&
    typeof row.dispatch_id === 'string'
  ) {
    return { runId: row.run_id, taskId: row.task_id, dispatchId: row.dispatch_id }
  }
  return undefined
}

function launchDigest(request: Launch): string {
  return createHash('sha256').update(request.description, 'utf16le').digest('hex')
}

export function createHwRunJobJournal(db: Database.Database) {
  db.exec(SCHEMA)
  const select = db.prepare(`SELECT issuer, subject, project_ref, request_key, digest,
    run_id, task_id, dispatch_id, recipient_key FROM hw_run_job_journal WHERE job_id = ?`)
  const insert = db.prepare(`INSERT INTO hw_run_job_journal
    (job_id, issuer, subject, project_ref, request_key, digest)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
  const update =
    db.prepare(`UPDATE hw_run_job_journal SET run_id = ?, task_id = ?, dispatch_id = ?, recipient_key = ?
    WHERE job_id = ? AND issuer = ? AND subject = ? AND project_ref = ?
      AND request_key = ? AND digest = ? AND dispatch_id IS NULL`)
  const bindRecipient = db.prepare(`UPDATE hw_run_job_journal SET recipient_key = ?
    WHERE job_id = ? AND dispatch_id IS NOT NULL AND recipient_key IS NULL`)

  function requireAutocommit() {
    if (db.isTransaction) {
      throw new Error('HW-run journal mutations require autocommit.')
    }
  }

  return {
    claim(request: Launch) {
      requireAutocommit()
      const { actor, jobId, projectRef, requestKey } = request
      const digest = launchDigest(request)
      if (
        insert.run(jobId, actor.issuer, actor.subject, projectRef, requestKey, digest).changes === 1
      ) {
        return { state: 'claimed' as const }
      }
      const prior = select.get(jobId)
      if (
        !prior ||
        prior.issuer !== actor.issuer ||
        prior.subject !== actor.subject ||
        prior.project_ref !== projectRef ||
        prior.request_key !== requestKey ||
        prior.digest !== digest
      ) {
        throw new Error('HW-run launch request conflicts with the journal.')
      }
      const receipt = receiptFrom(prior)
      return receipt ? { state: 'bound' as const, receipt } : { state: 'outcome_unknown' as const }
    },
    bind(request: Launch, receipt: HwRunReceipt, recipientKey?: string) {
      requireAutocommit()
      if (![receipt.runId, receipt.taskId, receipt.dispatchId].every((id) => nativeId.test(id))) {
        throw new Error('Invalid native HW-run receipt.')
      }
      if (
        update.run(
          receipt.runId,
          receipt.taskId,
          receipt.dispatchId,
          recipientKey ?? null,
          request.jobId,
          request.actor.issuer,
          request.actor.subject,
          request.projectRef,
          request.requestKey,
          launchDigest(request)
        ).changes !== 1
      ) {
        throw new Error('HW-run launch claim cannot be bound.')
      }
    },
    recipientKey(jobId: string) {
      const key = select.get(jobId)?.recipient_key
      return typeof key === 'string' ? key : undefined
    },
    bindRecipient(jobId: string, key: string) {
      requireAutocommit()
      bindRecipient.run(key, jobId)
      return select.get(jobId)?.recipient_key === key
    },
    ownedJob(jobId: string) {
      const row = select.get(jobId)
      const receipt = receiptFrom(row)
      if (
        !receipt ||
        typeof row?.issuer !== 'string' ||
        typeof row.subject !== 'string' ||
        typeof row.project_ref !== 'string'
      ) {
        return undefined
      }
      return {
        owner: { issuer: row.issuer, subject: row.subject },
        projectRef: row.project_ref,
        receipt
      }
    }
  }
}
