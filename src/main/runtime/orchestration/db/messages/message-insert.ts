import { notifyCrewOfMessage } from '../../crew/crew-mutation-notifications'
import { OrchestrationStore } from '../orchestration-store'
import type { WorkerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import type {
  MessageType,
  MessagePriority,
  MessageDeliveryContract,
  MessageRow
} from '../orchestration-records'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { generateId } from '../generated-id'
import { exposeMessageTimestamps } from '../utc-timestamp'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { notifyPeerMailQueued } from '../../federation/peer-mail/peer-mail-waiters'
import { ORCHESTRATION_UNBOUND_RUN_ID as UNBOUND_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { callerMailProvenance, type OrcaAuthoredMail } from './message-orca-provenance'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import {
  clearWorkerMailCutoff,
  recordWorkerMailCutoff,
  workerMailCutoff
} from './worker-mail-cutoff'
import { recordMessageSenderDispatch } from './message-sender-dispatch'
import { isDispatchAssignee } from '../dispatch-context/dispatch-lookup'
import { runBoundToCoordinator } from '../../addressing/orchestration-caller-identity'
import { recordWorkerDockDelegation } from '../../dock/worker-dock-delegations'
import { workerDockDelegationWake } from '../../dock/worker-dock-delegation-wake'

const MESSAGE_INSERT_SAVEPOINT = 'message_insert_batch'
const MESSAGE_MUTATION_SAVEPOINT = 'message_mutation_commit'
const HANDOFF_INSERT_SAVEPOINT = 'handoff_message_insert'

export type MessageInsert = {
  id?: string
  from: string
  to: string
  subject: string
  body?: string
  type?: MessageType
  priority?: MessagePriority
  threadId?: string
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
  /** The chat the sender addressed (bare session id), before routing rewrote `to` to its mailbox. */
  addressedSession?: string
  /** The party a bare address resolved to before its Run took delivery. */
  addressedParty?: OrchestrationPartyIdentity
  /** The Dispatch addressed before its worker's Run took over delivery. */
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

  // A later handover cannot tell us who coordinated this Dispatch when the mail was sent.
  private replyDispatchId(msg: MessageInsert): string | null {
    if (msg.orcaAuthored || msg.type === 'heartbeat') {
      return null
    }
    const { dispatches, dispatchLookup, runs } = this.orchestration
    const party = msg.addressedParty
    const targetId =
      msg.redirectedDispatchId ??
      (msg.to.startsWith('dispatch:') ? msg.to.slice('dispatch:'.length) : undefined)
    const target = targetId
      ? dispatches.getDispatchContextById(targetId)
      : party
        ? dispatchLookup.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
        : undefined
    if (!target || (party && !isDispatchAssignee(target, party.address, party.paneKey))) {
      return null
    }
    const run = runs.getRunRaw(target.run_id)
    if (
      run &&
      (msg.from === `run:${run.id}` ||
        runBoundToCoordinator(run, {
          terminalHandle: msg.from,
          paneKey: msg.senderPaneKey ?? null,
          orcaSessionId: parseOrcaSessionAddress(msg.from)
        }) ||
        (!msg.senderPaneKey && msg.from === run.coordinator_handle))
    ) {
      return target.id
    }
    // An explicit dispatch: address can select the recipient instead of the sender in send routing.
    const sender = dispatchLookup.getActiveDispatchForIdentity(msg.from, msg.senderPaneKey)
    if (!sender || sender.run_id !== target.run_id) {
      return null
    }
    if (sender.creator_dispatch_id === target.id) {
      return sender.id
    }
    return target.creator_dispatch_id === sender.id ? target.id : null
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
    // A handoff, its Run and sender rows, and the relation it records commit together: one savepoint around all.
    const handoff = type === 'handoff'
    if (handoff) {
      this.db.exec(`SAVEPOINT ${HANDOFF_INSERT_SAVEPOINT}`)
    }
    let delegated: string | null = null
    try {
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
        delivered_at, redirected_dispatch_id, reply_dispatch_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN datetime('now') END, ?, ?)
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
        msg.redirectedDispatchId ?? null,
        this.replyDispatchId(msg)
      )
      if (outboundDispatch && !isUsageLimitReminder(id, payload)) {
        // The reader also requires the exact SQLite receipt. An outer rollback leaves no proof.
        recordWorkerMailCutoff(this.orchestration, outboundDispatch, {
          id,
          sequence: lastInsertRowid
        })
      }
      // A handoff to another chat is remembered with the mail, so the sender's island can show its work.
      delegated = recordWorkerDockDelegation(this.orchestration, { ...msg, type }, id)
      if (handoff) {
        this.db.exec(`RELEASE ${HANDOFF_INSERT_SAVEPOINT}`)
      }
    } catch (error) {
      // An I/O error can end the whole transaction first; rolling back then would hide it.
      if (handoff && this.db.isTransaction) {
        this.db.exec(`ROLLBACK TO ${HANDOFF_INSERT_SAVEPOINT}`)
        this.db.exec(`RELEASE ${HANDOFF_INSERT_SAVEPOINT}`)
      }
      throw error
    }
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
    this.db.exec(`SAVEPOINT ${MESSAGE_INSERT_SAVEPOINT}`)
    try {
      const inserted = messages.map((message) => this.insertMessage(message))
      this.db.exec(`RELEASE ${MESSAGE_INSERT_SAVEPOINT}`)
      return inserted
    } catch (error) {
      this.db.exec(`ROLLBACK TO ${MESSAGE_INSERT_SAVEPOINT}`)
      this.db.exec(`RELEASE ${MESSAGE_INSERT_SAVEPOINT}`)
      throw error
    }
  }

  commitMessageMutation<T>(mutation: () => T): T {
    return runLifecycleWriteTransaction(this.db, MESSAGE_MUTATION_SAVEPOINT, mutation)
  }
}
