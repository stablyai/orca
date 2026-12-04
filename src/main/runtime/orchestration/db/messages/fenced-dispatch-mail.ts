import { createHash } from 'node:crypto'
import { OrchestrationError } from '../../orchestration-error'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../orchestration-db'

export type LocalDispatchProcess = {
  handle: string
  paneKey: string
  processIncarnation: string
  launchTokenHash: string
}

export function markFencedDispatchMailHandedToTerminal(
  db: OrchestrationDb,
  messageId: string
): void {
  db.db
    .prepare(
      "UPDATE fenced_dispatch_mail SET offered_at = datetime('now') WHERE message_id = ? AND offered_at IS NULL"
    )
    .run(messageId)
}

export type FencedDispatchRecipient = LocalDispatchProcess & {
  runId: string
  dispatchId: string
  runGeneration: number
  dispatchGeneration: number
}

type Actor = { issuer: string; subject: string; label: string }

const LOCAL_HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })

function ensureFencedDispatchMail(db: OrchestrationDb): void {
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS fenced_dispatch_mail (
      operation_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL UNIQUE,
      recipient_key TEXT NOT NULL,
      actor_issuer TEXT NOT NULL,
      actor_subject TEXT NOT NULL,
      actor_label TEXT NOT NULL,
      body TEXT NOT NULL,
      offered_at TEXT,
      acknowledged_at TEXT
    )
  `)
  if (
    !db.db
      .prepare("SELECT 1 FROM pragma_table_info('fenced_dispatch_mail') WHERE name = 'offered_at'")
      .get()
  ) {
    db.db.exec('ALTER TABLE fenced_dispatch_mail ADD COLUMN offered_at TEXT')
  }
}

export function currentFencedDispatchRecipient(
  db: OrchestrationDb,
  ids: { runId: string; dispatchId: string },
  process: LocalDispatchProcess
): FencedDispatchRecipient | undefined {
  if (
    !process.handle ||
    !process.paneKey ||
    !process.processIncarnation ||
    !process.launchTokenHash
  ) {
    return undefined
  }
  const row = db.db
    .prepare(`
    SELECT r.consumer_generation AS run_generation, d.consumer_generation AS dispatch_generation
    FROM dispatch_contexts d
    JOIN runs r ON r.id = d.run_id
    JOIN worker_dispatches w ON w.dispatch_id = d.id
    WHERE d.id = ? AND r.id = ? AND r.home_database = 'this_database'
      AND d.status = 'dispatched' AND w.state = 'ready'
      AND d.host_scope = ? AND d.launch_token_hash = ? AND d.capability_revoked_at IS NULL
      AND d.assignee_handle = ? AND d.assignee_pane_key = ? AND d.process_incarnation = ?
      AND NOT EXISTS (SELECT 1 FROM remote_dispatch_attachments a WHERE a.dispatch_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM remote_placements p WHERE p.dispatch_id = d.id OR p.task_id = d.task_id)
      AND NOT EXISTS (SELECT 1 FROM remote_dispatches rd WHERE rd.dispatch_id = d.id)
  `)
    .get(
      ids.dispatchId,
      ids.runId,
      LOCAL_HOST_SCOPE,
      process.launchTokenHash,
      process.handle,
      process.paneKey,
      process.processIncarnation
    )
  if (typeof row?.run_generation !== 'number' || typeof row.dispatch_generation !== 'number') {
    return undefined
  }
  return {
    runId: ids.runId,
    dispatchId: ids.dispatchId,
    handle: process.handle,
    paneKey: process.paneKey,
    processIncarnation: process.processIncarnation,
    launchTokenHash: process.launchTokenHash,
    runGeneration: row.run_generation,
    dispatchGeneration: row.dispatch_generation
  }
}

export function fencedDispatchRecipientKey(recipient: FencedDispatchRecipient): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        recipient.runId,
        recipient.dispatchId,
        recipient.runGeneration,
        recipient.dispatchGeneration,
        recipient.handle,
        recipient.paneKey,
        recipient.processIncarnation,
        recipient.launchTokenHash
      ])
    )
    .digest('hex')
}

export function getFencedDispatchMailReplay(
  db: OrchestrationDb,
  args: { operationId: string; actor: Actor; recipientKey: string; body: string }
): string | undefined {
  ensureFencedDispatchMail(db)
  const prior = db.db
    .prepare(`SELECT message_id, recipient_key, actor_issuer, actor_subject,
    actor_label, body FROM fenced_dispatch_mail WHERE operation_id = ?`)
    .get(args.operationId)
  if (!prior) {
    return undefined
  }
  if (
    typeof prior.message_id !== 'string' ||
    prior.recipient_key !== args.recipientKey ||
    prior.actor_issuer !== args.actor.issuer ||
    prior.actor_subject !== args.actor.subject ||
    prior.actor_label !== args.actor.label ||
    prior.body !== args.body
  ) {
    throw new OrchestrationError('request_mismatch', 'The mail operation was already used.')
  }
  return prior.message_id
}

// Ingress must authenticate the actor and attest the live process independently.
// Exact receipt replay reports the prior commit, even when the target has since changed.
export function enqueueFencedDispatchMail(
  db: OrchestrationDb,
  args: { operationId: string; actor: Actor; recipient: FencedDispatchRecipient; body: string },
  getLiveProcess: () => LocalDispatchProcess | undefined
): { messageId: string; replayed: boolean } {
  return runLifecycleWriteTransaction(db.db, 'fenced_dispatch_enqueue', () => {
    const { actor, operationId, recipient, body } = args
    const key = fencedDispatchRecipientKey(recipient)
    const prior = getFencedDispatchMailReplay(db, { operationId, actor, recipientKey: key, body })
    if (prior) {
      return { messageId: prior, replayed: true }
    }
    const liveProcess = getLiveProcess()
    const current = liveProcess && currentFencedDispatchRecipient(db, recipient, liveProcess)
    if (!current || fencedDispatchRecipientKey(current) !== key) {
      throw new OrchestrationError(
        'consumer_fenced',
        'The selected recipient is no longer current.'
      )
    }
    const message = db.insertMessage({
      runId: recipient.runId,
      from: 'fenced-dispatch-mail',
      to: 'fenced-dispatch-mail',
      subject: 'Protected message',
      deliveryContract: 'audit_only'
    })
    db.db
      .prepare(`
      INSERT INTO fenced_dispatch_mail
        (operation_id, message_id, recipient_key, actor_issuer, actor_subject, actor_label, body)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
      .run(operationId, message.id, key, actor.issuer, actor.subject, actor.label, body)
    return { messageId: message.id, replayed: false }
  })
}
