import type { OrchestrationMethodAccessDeclaration } from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import {
  getRemoteDispatch,
  getRemoteOwnedQuestion,
  recordRemoteAskAnswered
} from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { stringField } from './remote-owned-answers'

export type RemoteSubject = {
  link: RemoteRunLinkRow
  dispatchId?: string
  questionId?: string
  messageId?: string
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
    const question = kind === 'message' && value ? getRemoteOwnedQuestion(db, value) : undefined
    const dispatchId =
      kind === 'dispatch'
        ? value
        : kind === 'party' && value?.startsWith('dispatch:')
          ? value.slice('dispatch:'.length)
          : kind === 'message' && value && !question && method === 'orchestration.reply'
            ? readMessageSenderDispatch(db, value)?.dispatchId
            : undefined
    const record = dispatchId ? getRemoteDispatch(db, dispatchId) : undefined
    const conversationId = record?.conversation_id ?? question?.conversation_id
    const link = conversationId ? getRemoteRunLink(db, conversationId) : undefined
    if (link) {
      return {
        link,
        dispatchId: record?.dispatch_id,
        questionId: question?.message_id,
        messageId: kind === 'message' ? value : undefined
      }
    }
  }
  return undefined
}

export function recordForwardedReply(db: OrchestrationDb, subject: RemoteSubject): void {
  if (subject.questionId) {
    // The answer never runs this Orca's reply, so its question's ending is recorded here.
    recordRemoteAskAnswered(db, subject.questionId)
  }
  if (subject.messageId) {
    db.markAsRead([subject.messageId], { kind: 'reply' })
  }
}
