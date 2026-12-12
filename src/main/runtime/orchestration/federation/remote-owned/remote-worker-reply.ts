import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import type { MessageRow } from '../../db/orchestration-records'
import { callerDispatch } from '../../transfer/worker-transfer-endpoints'
import { replySubject } from '../../../../../shared/orchestration/mailbox/reply-subject'
import { supersededReplyWarning } from '../../../rpc/methods/orchestration/messaging/superseded-reply-warning'
import type { RemoteSubject } from './remote-owned-subject'
import { LOCAL_ONLY_SEND_FIELDS } from './teammate-mail-send'

type Values = Record<string, unknown>
type Forward = (method: string, params: Values) => Promise<unknown>

/** A call about a worker a paired server owns, as it goes there: a reply to its mail as a send to it,
 *  and a send from its teammate here naming that teammate. */
export async function forwardWorkerMail(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  method: string,
  subject: RemoteSubject,
  values: Values,
  forward: Forward
): Promise<unknown> {
  const from = typeof values.from === 'string' ? values.from : undefined
  if (subject.replyTo) {
    const body = typeof values.body === 'string' ? values.body : undefined
    return replyToRemoteWorker(runtime, ctx, subject, subject.replyTo, { from, body }, forward)
  }
  const sender =
    method === 'orchestration.send' ? teammateSender(runtime, ctx, subject, from, values) : {}
  return forward(method, { ...values, ...sender })
}

/**
 * The server never had this Orca's copy of the mail, and its worker's terminal may be gone, so the
 * reply goes as a send to its Dispatch there: to a finished worker it continues on that worker's
 * next Dispatch of the same task, as mail to a finished worker here does.
 */
async function replyToRemoteWorker(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  subject: RemoteSubject,
  original: MessageRow,
  { from, body }: { from?: string; body?: string },
  forward: Forward
): Promise<unknown> {
  const db = runtime.getOrchestrationDb()
  // Read before the reply is sent, as a reply here does.
  const superseded = supersededReplyWarning(db, original)
  const mail = {
    to: `dispatch:${subject.dispatchId}`,
    type: 'status',
    subject: replySubject(original.subject),
    body,
    threadId: original.thread_id ?? original.id
  }
  const result = await forward('orchestration.send', {
    ...mail,
    ...teammateSender(runtime, ctx, subject, from, mail)
  })
  db.markAsRead([original.id], { kind: 'reply' })
  if (!superseded || !result || typeof result !== 'object') {
    return result
  }
  const warnings = 'warnings' in result && Array.isArray(result.warnings) ? result.warnings : []
  return { ...result, warnings: [...warnings, superseded] }
}

/** A worker of the same Run here mailing its teammate there is named, so the teammate's reply comes back to it. */
function teammateSender(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  subject: RemoteSubject,
  from: string | undefined,
  values: Values
): Values {
  const caller = callerDispatch(runtime, ctx, from)
  return caller &&
    caller.runId === subject.link.run_id &&
    caller.dispatchId !== subject.dispatchId &&
    values.to === `dispatch:${subject.dispatchId}` &&
    (values.type ?? 'status') === 'status' &&
    LOCAL_ONLY_SEND_FIELDS.every((field) => values[field] === undefined || values[field] === false)
    ? { teammateFrom: `dispatch:${caller.dispatchId}` }
    : {}
}
