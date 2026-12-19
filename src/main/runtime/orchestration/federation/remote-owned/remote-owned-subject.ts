import type { OrchestrationMethodAccessDeclaration } from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import {
  getRemoteDispatch,
  getRemoteOwnedQuestion,
  isRemoteDispatchTerminal,
  recordRemoteAskAnswered
} from '../../db/remote-owned/remote-dispatch-records'
import {
  getOpenRemoteRunLink,
  getRemoteRunLink,
  type RemoteRunLinkRow
} from '../../db/remote-owned/remote-run-links'
import { stringField } from './remote-owned-answers'

export type RemoteSubject = {
  link: RemoteRunLinkRow
  dispatchId?: string
  questionId?: string
  handoffId?: string
}

/** The worker or message a call names, when a paired server owns it. Tasks stay in this Orca's graph. */
export function remoteSubject(
  db: OrchestrationDb,
  method: string,
  access: OrchestrationMethodAccessDeclaration,
  values: Record<string, unknown>
): RemoteSubject | undefined {
  for (const [field, kind] of Object.entries(access.targets)) {
    const value = stringField(values, field)
    const dispatchId =
      kind === 'dispatch'
        ? value
        : kind === 'party' && value?.startsWith('dispatch:')
          ? value.slice('dispatch:'.length)
          : undefined
    const record = dispatchId ? getRemoteDispatch(db, dispatchId) : undefined
    const question = kind === 'message' && value ? getRemoteOwnedQuestion(db, value) : undefined
    const conversationId = record?.conversation_id ?? question?.conversation_id
    const link = conversationId ? getRemoteRunLink(db, conversationId) : undefined
    if (link) {
      return { link, dispatchId: record?.dispatch_id, questionId: question?.message_id }
    }
  }
  return method === 'orchestration.reply' ? remoteHandoff(db, values) : undefined
}

function remoteHandoff(
  db: OrchestrationDb,
  values: Record<string, unknown>
): RemoteSubject | undefined {
  const id = stringField(values, 'id')
  // An explicit --on must still reach the ordinary reply handler's refusal.
  if (!id || values.on !== undefined) {
    return undefined
  }
  const sender = readMessageSenderDispatch(db, id)
  const worker = sender && getRemoteDispatch(db, sender.dispatchId)
  if (!worker || isRemoteDispatchTerminal(worker)) {
    return undefined
  }
  const mail = db.getMessageById(id)
  if (
    mail?.type !== 'handoff' ||
    mail.run_id !== worker.run_id ||
    (values.run !== undefined && values.run !== mail.run_id)
  ) {
    return undefined
  }
  const link = getOpenRemoteRunLink(db, worker.conversation_id)
  return link ? { link, dispatchId: worker.dispatch_id, handoffId: id } : undefined
}

export function recordForwardedReply(db: OrchestrationDb, subject: RemoteSubject): void {
  if (subject.questionId) {
    // The answer never runs this Orca's reply, so its question's ending is recorded here.
    recordRemoteAskAnswered(db, subject.questionId)
  } else if (subject.handoffId) {
    db.markAsRead([subject.handoffId], { kind: 'reply' })
  }
}
