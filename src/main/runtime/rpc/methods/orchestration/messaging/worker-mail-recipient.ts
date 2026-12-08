import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { currentDispatchAssigneeRun } from './recipient-routing'
import type { MessageInsert } from '../../../../orchestration/db/messages/message-insert'
import { workerMailRecipientEvidence } from '../../../orchestration/peer-worker-mail-evidence'

export function workerForAddress(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  address: string
): string | undefined {
  if (address.startsWith('dispatch:')) {
    return address.slice('dispatch:'.length)
  }
  const isRun = address.startsWith('run:')
  const run = isRun ? db.getRun(address.slice('run:'.length)) : undefined
  if (isRun && !run) {
    return undefined
  }
  const target =
    run?.coordinator_handle ??
    (run?.coordinator_orca_session_id
      ? `orca_session_id:${run.coordinator_orca_session_id}`
      : address)
  const party = resolveOrchestrationParty(target, db)
  const handle = party.terminalHandle ?? party.address
  const paneKey = party.paneKey ?? runtime.getTerminalPaneKey(handle) ?? undefined
  const candidates = db.getActiveDispatchMailboxOwners(handle, paneKey)
  const worker = candidates.length === 1 ? candidates[0] : undefined
  if (!worker || (run && currentDispatchAssigneeRun(runtime, db, worker)?.id !== run.id)) {
    return undefined
  }
  return worker.id
}

function captureWorkerRecipients<T>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  hasMutableRecipient: boolean,
  insert: () => T,
  rows: (value: T) => readonly { id: string; to_handle: string }[]
): { value: T; evidence: object } {
  const recipients: Record<string, string | null> = {}
  if (!hasMutableRecipient) {
    return { value: insert(), evidence: {} }
  }
  try {
    db.db.exec('SAVEPOINT worker_mail_recipient')
  } catch {
    return { value: insert(), evidence: {} }
  }
  try {
    const value = insert()
    for (const row of rows(value)) {
      if (row.to_handle.startsWith('dispatch:')) {
        continue
      }
      try {
        recipients[row.id] = workerForAddress(runtime, db, row.to_handle) ?? null
      } catch {
        // Mail delivery must not depend on optional receipt evidence.
        recipients[row.id] = null
      }
    }
    db.db.exec('RELEASE worker_mail_recipient')
    return { value, evidence: workerMailRecipientEvidence(recipients) }
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK TO worker_mail_recipient')
      db.db.exec('RELEASE worker_mail_recipient')
    }
    throw error
  }
}

type WorkerMailCapture = {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  captureWorkerMailRecipients: boolean
}

export function insertWorkerMailMessage(
  { runtime, db, captureWorkerMailRecipients }: WorkerMailCapture,
  message: MessageInsert
) {
  return captureWorkerRecipients(
    runtime,
    db,
    captureWorkerMailRecipients && !message.to.startsWith('dispatch:'),
    () => db.insertMessage(message),
    (row) => [row]
  )
}

export function insertWorkerMailMessages(
  { runtime, db, captureWorkerMailRecipients }: WorkerMailCapture,
  messages: MessageInsert[]
) {
  return captureWorkerRecipients(
    runtime,
    db,
    captureWorkerMailRecipients && messages.some((message) => !message.to.startsWith('dispatch:')),
    () => db.insertMessages(messages),
    (rows) => rows
  )
}
