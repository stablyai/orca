import type { PendingReplyDeadline } from './reply-deadline'
import { notifyCrewOfMessage } from '../../crew/crew-mutation-notifications'
import { OrchestrationStore } from '../orchestration-store'
import type { WorkerSettings } from '#shared/orchestration/workers/worker-settings'
import type {
  MessageType,
  MessagePriority,
  MessageDeliveryContract,
  MessageRow
} from '../orchestration-records'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { generateId } from '../generated-id'
import { exposeMessageTimestamps } from '../utc-timestamp'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { notifyPeerMailQueued } from '../../federation/peer-mail/peer-mail-waiters'
import { ORCHESTRATION_UNBOUND_RUN_ID as UNBOUND_RUN_ID } from '#shared/orchestration/orchestration-rpc-contract'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { callerMailProvenance, type OrcaAuthoredMail } from './message-orca-provenance'
import { BACKGROUND_WAKE_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import {
  clearWorkerMailCutoff,
  recordWorkerMailCutoff,
  workerMailCutoff
} from './worker-mail-cutoff'
import { recordMessageSenderDispatch } from './message-sender-dispatch'
import { recordWorkerDockDelegation } from '../../dock/worker-dock-delegations'
import { workerDockDelegationWake } from '../../dock/worker-dock-delegation-wake'

const MESSAGE_MUTATION_SAVEPOINT = 'message_mutation_commit'

export type MessageInsert = {
  id?: string
  from: string
  to: string
  subject: string
  body?: string
  type?: MessageType
  priority?: MessagePriority
  threadId?: string
  /** Only the sender can request this clock, never an untrusted message payload. */
  deadlineMs?: number
  remindAfterMs?: number
  payload?: string
  workerSettings?: WorkerSettings
  senderPaneKey?: string
  runId?: string
  answerSenderSnapshot?: string
  /** The message this answers: what settles that ask, whatever thread or mailbox the reply lands in. */
  replyTo?: string
  deliveryContract?: MessageDeliveryContract
  /** The Dispatch whose worker sent this, as the sender's own check found it; names it on every card. */
  senderDispatchId?: string
  /** Orca wrote this mail itself, so its payload (and for item mail its sender) stands. */
  orcaAuthored?: OrcaAuthoredMail
  /** The bot request this answers or tells of, by Orca's own finding; kept in the payload, where a
   *  sender's word for it never stands. */
  aboutRequest?: string
  /** The chat the sender addressed (bare session id), before routing rewrote `to` to its mailbox. */
  addressedSession?: string
  /** The Dispatch whose mail goes to a Run by redirection or on settlement. */
  redirectedDispatchId?: string
  /** False for a group send's fan-out: it never records a handoff to one chat. */
  delegation?: boolean
  /** Store as already read and delivered so it stays on record without waking or queuing for a mailbox. */
  handled?: true
}

function isUsageLimitReminder(id: string, payload: string | undefined): boolean {
  if (!id.startsWith('msg_stop_') || !payload) {
    return false
  }
  try {
    const facts: unknown = JSON.parse(payload)
    return typeof facts === 'object' && facts !== null && 'stalledSince' in facts
  } catch {
    return false
  }
}

export class MessageStore extends OrchestrationStore {
  insertMessage(msg: MessageInsert): MessageRow {
    const message = this.writeMessage(msg)
    notifyCrewOfMessage(this.orchestration, message)
    return message
  }

  private writeMessage(msg: MessageInsert): MessageRow {
    const type = msg.type ?? 'status'
    const id = msg.id ?? generateId('msg')
    const outboundDispatch =
      msg.senderDispatchId &&
      type !== 'heartbeat' &&
      (isStructuredWorkerHandle(msg.from) || parseOrcaSessionAddress(msg.from))
        ? msg.senderDispatchId
        : undefined
    // A handoff's delegation and any reply clock must commit with the mail they describe.
    const store = () => {
      // Unbound senders get a lazily created unbound Run; the legacy Run denotes pre-Runs data to skew probes.
      const runId = msg.runId ?? UNBOUND_RUN_ID
      if (msg.runId == null) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO runs (id, objective, home_database, consumer_generation, legacy)
           VALUES (?, 'Mail from terminals in no Run', 'this_database', 0, 0)`
          )
          .run(UNBOUND_RUN_ID)
      }
      const payload = callerMailProvenance(msg)
      const deliveryContract = msg.deliveryContract ?? 'current_delivery'
      this.orchestration.runs.requireRun(runId)
      // A heartbeat is never shown, so it names no one. Before the insert, whose trigger queues a peer Run's mail home with it.
      if (msg.senderDispatchId && type !== 'heartbeat') {
        recordMessageSenderDispatch(this.orchestration, id, msg.senderDispatchId)
      }
      // Heartbeats and pre-handled receipts stay on record without reaching a mailbox or waking it.
      const handled = type === 'heartbeat' || msg.handled ? 1 : 0
      const stmt = this.db.prepare(`
      INSERT INTO messages (
        id, run_id, delivery_contract, from_handle, to_handle, subject, body,
        type, priority, thread_id, payload, sender_pane_key, answer_sender_snapshot, reply_to, read,
        delivered_at, redirected_dispatch_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN datetime('now') END, ?)
    `)
      const { lastInsertRowid } = stmt.run(
        id,
        runId,
        deliveryContract,
        msg.from,
        msg.to,
        msg.subject,
        msg.body ?? '',
        type,
        msg.priority ?? 'normal',
        msg.threadId ?? null,
        payload ?? null,
        msg.senderPaneKey ?? null,
        msg.answerSenderSnapshot ?? null,
        msg.replyTo ?? null,
        handled,
        handled,
        msg.redirectedDispatchId ?? null
      )
      if (outboundDispatch && !isUsageLimitReminder(id, payload)) {
        // The reader also requires the exact SQLite receipt. An outer rollback leaves no proof.
        recordWorkerMailCutoff(this.orchestration, outboundDispatch, {
          id,
          sequence: lastInsertRowid
        })
      }
      if (msg.deadlineMs !== undefined) {
        this.startReplyDeadline(id, msg.deadlineMs, msg.remindAfterMs)
      }
      return recordWorkerDockDelegation(this.orchestration, { ...msg, type }, id)
    }
    const delegated =
      type === 'handoff' || msg.deadlineMs !== undefined
        ? this.commitMessageMutation(store)
        : store()
    if (
      type !== 'heartbeat' &&
      msg.from !== BACKGROUND_WAKE_SENDER &&
      msg.to.startsWith('dispatch:')
    ) {
      const dispatchId = msg.to.slice('dispatch:'.length)
      if (workerMailCutoff(this.orchestration, dispatchId)?.remoteQuota) {
        clearWorkerMailCutoff(this.db, dispatchId)
      }
    }
    if (delegated) {
      workerDockDelegationWake(this.orchestration).queue(delegated, id)
    }
    // Mail filed in a peer Run is queued home by trigger in this statement.
    notifyPeerMailQueued(this.db)
    return exposeMessageTimestamps(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
      this.db
        .prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE id = ?`)
        .get(id) as MessageRow
    )
  }

  insertMessages(messages: MessageInsert[]): MessageRow[] {
    return this.commitMessageMutation(() => messages.map((message) => this.insertMessage(message)))
  }

  /** Armed only for opted-in sends. A rollback before the microtask merely causes an early reread. */
  onReplyDeadline?: (nextAt: number) => void

  private startReplyDeadline(id: string, deadlineMs: number, remindAfterMs?: number): void {
    const accepted = Date.now()
    const next = accepted + (remindAfterMs ?? deadlineMs)
    this.db
      .prepare(
        'INSERT INTO reply_deadlines (message_id, accepted_at, deadline_at, next_at) VALUES (?, ?, ?, ?)'
      )
      .run(id, accepted, accepted + deadlineMs, next)
    queueMicrotask(() => this.onReplyDeadline?.(next))
  }

  nextReplyDeadline(): PendingReplyDeadline | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema and predicate guarantee these five columns and a non-null next_at.
    return this.db
      .prepare(
        `SELECT message_id, accepted_at, deadline_at, next_at, notice_id FROM reply_deadlines
       WHERE next_at IS NOT NULL ORDER BY next_at LIMIT 1`
      )
      .get() as PendingReplyDeadline | undefined
  }

  /** Claim inside the notice's transaction. A concurrent resolution or another timer wins only once. */
  advanceReplyDeadline(
    row: PendingReplyDeadline,
    next: number | null,
    noticeId: string | null
  ): boolean {
    return (
      this.db
        .prepare(
          'UPDATE reply_deadlines SET next_at = ?, notice_id = ? WHERE message_id = ? AND next_at = ? AND resolved_at IS NULL'
        )
        .run(next, noticeId, row.message_id, row.next_at).changes > 0
    )
  }

  resolveReplyDeadline(id: string): { notice_id: string | null } | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RETURNING selects the nullable TEXT notice_id or no row.
    return this.db
      .prepare(
        'UPDATE reply_deadlines SET next_at = NULL, resolved_at = coalesce(resolved_at, ?) WHERE message_id = ? RETURNING notice_id'
      )
      .get(Date.now(), id) as { notice_id: string | null } | undefined
  }

  commitMessageMutation<T>(mutation: () => T): T {
    return runLifecycleWriteTransaction(this.db, MESSAGE_MUTATION_SAVEPOINT, mutation)
  }
}
