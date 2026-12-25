// A worker's mail a server queued for this Orca: recorded as the Run's mail, or held for a teammate.

import type { RemoteOwnedWorkerMail } from '../../../../../shared/orchestration/remote-owned-wire'
import { dropReaderlessRunQuestions } from '../questions/readerless-run-questions'
import type { MessageType, RunRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { presentImportedPeerItem } from '../../mailbox/formatting/imported-peer-item-presentation'
import { recordRemoteDispatchReport } from './remote-dispatch-records'
import { adoptRemoteAttempt } from './remote-placements'
import { recordMessageSenderDispatch } from '../messages/message-sender-dispatch'
import {
  carriesTeammateMail,
  holdTeammateMail,
  teammateRelayMailbox
} from '../../federation/remote-owned/teammate-mail-relay'
import { workerReportSignInMessage } from '../../workers/launch/worker-agent-computer-words'
import { usageLimitContinueOnLine } from '../../worker-accounts/worker-account-room'
import type { RemoteRunLinkRow } from './remote-run-links'

/** Mail to wake its mailbox for once the import commits, or a worker's mail to a teammate on
 *  another host, which Orca delivers there instead of waking the coordinator. */
export type ImportedRemoteOwnedMail = { to: string; type: MessageType } | { teammateMail: true }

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
  if (db.inbox.getMessageById(mail.id)) {
    return undefined
  }
  const relayed = carriesTeammateMail(mail.message.payload)
  const to = relayed ? teammateRelayMailbox(link.run_id) : `run:${link.run_id}`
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
  const continueOn = usageLimitContinueOnLine(mail.message.payload)
  const body = [signIn, presented.body, continueOn].filter(Boolean).join('\n')
  db.messages.insertMessage({
    id: mail.id,
    from: presented.from,
    to,
    subject: mail.message.subject,
    body,
    type: mail.message.type,
    priority: mail.message.priority,
    threadId: mail.message.threadId ?? undefined,
    replyTo: mail.message.replyTo ?? undefined,
    payload: mail.message.payload ?? undefined,
    runId: link.run_id,
    ...(relayed ? { deliveryContract: 'audit_only' as const } : {})
  })
  if (mail.dispatchId && mail.taskId) {
    // After the insert, so its peer-Run queue trigger never carries a server's Dispatch onward.
    recordMessageSenderDispatch(db, mail.id, mail.dispatchId)
  }
  if (relayed) {
    holdTeammateMail(db, link, mail)
    return { teammateMail: true }
  }
  if (mail.message.type === 'question') {
    // No one coordinates the Run here now, or its chat was deleted: its worker there is told at once.
    const run = db.runs.getRun(link.run_id)
    dropReaderlessRunQuestions(db, link.run_id, run && deletedChat?.(run))
  }
  return { to, type: mail.message.type }
}
