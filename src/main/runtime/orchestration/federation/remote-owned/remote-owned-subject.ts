import type { OrchestrationMethodAccessDeclaration } from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  getRemoteDispatch,
  getRemoteOwnedQuestion
} from '../../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { stringField } from './remote-owned-answers'

export type RemoteSubject = { link: RemoteRunLinkRow; dispatchId?: string; questionId?: string }

/** The worker or question a call names, when a paired server owns it. Tasks stay in this Orca's graph. */
export function remoteSubject(
  db: OrchestrationDb,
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
  return undefined
}
