import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationMethodAccessDeclaration } from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import {
  getRemoteDispatch,
  getRemoteOwnedQuestion
} from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'

export type RemoteSubject = {
  link: RemoteRunLinkRow
  dispatchId?: string
  questionId?: string
  /** Plain mail from that worker, which a reply answers as a send to it. */
  replyTo?: MessageRow
}

type Values = Record<string, unknown>

/** The worker or question a call names, or the worker whose mail a reply answers, when a paired
 *  server owns it. Tasks stay in this Orca's graph. */
export function remoteSubject(
  db: OrchestrationDb,
  access: OrchestrationMethodAccessDeclaration,
  method: string,
  values: Values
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
  const replyTo = method === 'orchestration.reply' ? stringField(values, 'id') : undefined
  return replyTo ? remoteWorkerMail(db, replyTo) : undefined
}

/** Plain mail from a worker a paired server owns, by its sender's Dispatch. */
function remoteWorkerMail(db: OrchestrationDb, id: string): RemoteSubject | undefined {
  const original = db.inbox.getMessageById(id)
  if (!original) {
    return undefined
  }
  const sender =
    readMessageSenderDispatch(db, id)?.dispatchId ??
    (original.from_handle.startsWith('dispatch:')
      ? original.from_handle.slice('dispatch:'.length)
      : undefined)
  const record = sender ? getRemoteDispatch(db, sender) : undefined
  const link = record ? getRemoteRunLink(db, record.conversation_id) : undefined
  return record && link && link.run_id === original.run_id
    ? { link, dispatchId: record.dispatch_id, replyTo: original }
    : undefined
}

function stringField(values: Values, field: string): string | undefined {
  const value = values[field]
  return typeof value === 'string' && value !== '' ? value : undefined
}
