import type { RemoteOwnedWorkerMail } from '../../../../../shared/orchestration/remote-owned-wire'
import {
  reportedWorkerSettings,
  type WorkerSettings
} from '../../../../../shared/orchestration/workers/worker-settings'
import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import type { MessageType, RunRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { presentImportedPeerItem } from '../../mailbox/formatting/imported-peer-item-presentation'
import { recordRemoteDispatchReport } from './remote-dispatch-records'
import { adoptRemoteAttempt } from './remote-placements'
import { recordMessageSenderDispatch } from '../messages/message-sender-dispatch'
import { workerReportSignInMessage } from '../../workers/launch/worker-agent-computer-words'
import type { RemoteRunLinkRow } from './remote-run-links'

/** Mail to wake its mailbox for once the import commits. */
export type ImportedRemoteOwnedMail = { to: string; type: MessageType }

/** Files a server worker's final message in the Run's mailbox here, bound to the server's Dispatch. */
export function importWorkerMail(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  mail: RemoteOwnedWorkerMail,
  deletedChat: ((run: RunRow) => string | undefined) | undefined
): ImportedRemoteOwnedMail | undefined {
  if (mail.dispatchId && mail.taskId) {
    adoptRemoteAttempt(db, link, { taskId: mail.taskId, dispatchId: mail.dispatchId })
    if (mail.message.type === 'worker_done') {
      recordRemoteDispatchReport(db, mail.dispatchId, mail.message.subject)
    }
    if (mail.message.type === 'question') {
      db.db
        .prepare(
          `INSERT OR IGNORE INTO remote_owned_questions (
             message_id, conversation_id, run_id, environment_id, dispatch_id
           ) VALUES (?, ?, ?, ?, ?)`
        )
        .run(mail.id, link.conversation_id, link.run_id, link.environment_id, mail.dispatchId)
    }
  }
  if (db.getMessageById(mail.id)) {
    return undefined
  }
  const to = `run:${link.run_id}`
  const presented = presentImportedPeerItem({
    kind: 'worker_mail',
    from: mail.message.from,
    body: mail.message.body
  })
  // The server can only say "this computer"; here it has the name this Orca paired it under.
  const signIn = workerReportSignInMessage(
    mail.message.payload,
    link.server_name ?? link.environment_id
  )
  db.insertMessage({
    id: mail.id,
    from: presented.from,
    to,
    subject: mail.message.subject,
    body: signIn ? `${signIn}\n${presented.body}` : presented.body,
    type: mail.message.type,
    priority: mail.message.priority,
    threadId: mail.message.threadId ?? undefined,
    replyTo: mail.message.replyTo ?? undefined,
    payload: mail.message.payload ?? undefined,
    workerSettings: importedWorkerSettings(mail),
    runId: link.run_id
  })
  if (mail.dispatchId && mail.taskId) {
    // After the insert, so its peer-Run queue trigger never carries a server's Dispatch onward.
    recordMessageSenderDispatch(db, mail.id, mail.dispatchId)
  }
  if (mail.message.type === 'question') {
    // No one coordinates the Run here now, or its chat was deleted: its worker there is told at once.
    const run = db.getRun(link.run_id)
    dropReaderlessRunQuestions(db, link.run_id, run && deletedChat?.(run))
  }
  return { to, type: mail.message.type }
}

/** The server stamps settings only on its own worker's report, so only such a report keeps them here. */
function importedWorkerSettings(mail: RemoteOwnedWorkerMail): WorkerSettings | undefined {
  if (mail.message.type !== 'worker_done' || !mail.dispatchId || !mail.taskId) {
    return undefined
  }
  try {
    const payload: unknown = JSON.parse(mail.message.payload ?? '')
    return payload && typeof payload === 'object' && 'workerSettings' in payload
      ? reportedWorkerSettings(payload.workerSettings)
      : undefined
  } catch {
    return undefined
  }
}
