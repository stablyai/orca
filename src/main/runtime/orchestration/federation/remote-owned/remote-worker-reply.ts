import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import type { MessageRow } from '../../db/orchestration-records'
import { authenticatedTeammateSender } from './teammate-sender-identity'
import { replySubject } from '#shared/orchestration/mailbox/reply-subject'
import { supersededReplyWarning } from '../../../rpc/methods/orchestration/messaging/superseded-reply-warning'
import type { RemoteSubject } from './remote-owned-subject'
import { LOCAL_ONLY_SEND_FIELDS } from './teammate-mail-send'
import { OrchestrationError } from '../../orchestration-error'
import { partyReadsMail } from '../../addressing/role-mailbox-reader'
import { resolveOrchestrationCaller } from '../../../rpc/methods/orchestration/runs/run-scope'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { isEquivalentPaneKey } from '../../db/pane-key-match'
import { isPersonCaller } from '../../../rpc/methods/orchestration/access/worker-approval-access'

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
  // Only this Orca names the sending teammate, from the caller it authenticated.
  const { teammateFrom: _declared, ...ownValues } = values
  if (subject.replyTo) {
    const body = typeof values.body === 'string' ? values.body : undefined
    return replyToRemoteWorker(runtime, ctx, subject, subject.replyTo, { from, body }, forward)
  }
  const sender =
    method === 'orchestration.send'
      ? mailSender(runtime, ctx, subject, from, ownValues)
      : forwardedCaller(runtime, ctx, method, subject, from)
  return forward(method, { ...ownValues, ...sender })
}

/** Calls a worker of the Run may make about a worker on a paired server it started. */
const STARTER_CALLS: ReadonlySet<string> = new Set([
  'orchestration.workerStop',
  'orchestration.workerRelease',
  'orchestration.workerAbandon',
  'orchestration.approvalAnswer'
])
/** Calls the server runs only as the Run's coordinator's, or its worker's from STARTER_CALLS. */
const CALLER_CHECKED_CALLS: ReadonlySet<string> = new Set([
  ...STARTER_CALLS,
  'orchestration.ask',
  'orchestration.wakeAnswer',
  'orchestration.sessionArchiveSeal'
])

/**
 * Who a call about a worker on a paired server comes from, as the server reads it, by mail's rule: a
 * person, or the Run's coordinator, goes as the coordinator's; the worker here that started it is
 * named; any other caller is refused before it has any effect. A caller with no session or terminal
 * at all goes as the coordinator's, as the same call about a worker here runs for it.
 */
export function forwardedCaller(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  method: string,
  subject: RemoteSubject,
  from: string | undefined
): Values {
  const session = ctx.orchestrationCaller?.kind === 'peer' ? undefined : ctx.orchestrationCaller
  const unidentified = !from && !ctx.orchestrationCompatibilityEvidence?.terminalHandle && !session
  if (!CALLER_CHECKED_CALLS.has(method) || isPersonCaller(ctx) || unidentified) {
    return {}
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const starter = STARTER_CALLS.has(method)
    ? authenticatedTeammateSender(
        runtime,
        ctx,
        from,
        ({ runId, dispatchId }) =>
          runId === subject.link.run_id && startedRemoteDispatch(db, dispatchId, subject.dispatchId)
      )
    : null
  return coordinatorOr(
    runtime,
    ctx,
    subject,
    from,
    starter ? { teammateFrom: `dispatch:${starter.dispatchId}` } : undefined,
    `Only this Run's coordinator${STARTER_CALLS.has(method) ? ', or the worker of the Run that started it, from its own terminal,' : ''} runs ${method} on ${subject.dispatchId ? `dispatch:${subject.dispatchId}` : 'a worker'} on its paired server. Nothing was sent.`
  )
}

/** Whether a paired server's Dispatch was started from the terminal or session of this worker here. */
function startedRemoteDispatch(
  db: OrchestrationDb,
  workerDispatchId: string,
  remoteDispatchId: string | undefined
): boolean {
  const record = remoteDispatchId ? getRemoteDispatch(db, remoteDispatchId) : undefined
  const worker = db.dispatches.getDispatchContextById(workerDispatchId)
  if (!record || !worker) {
    return false
  }
  if (record.creator_orca_session_id) {
    return record.creator_orca_session_id === worker.assignee_orca_session_id
  }
  return (
    !!record.creator_pane_key &&
    !!worker.assignee_pane_key &&
    isEquivalentPaneKey(record.creator_pane_key, worker.assignee_pane_key)
  )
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const replier = declaredCaller(runtime, ctx, from)
  if (!replier || !partyReadsMail(db, original.to_handle, replier)) {
    throw new OrchestrationError(
      'forbidden',
      `${original.id} was not sent to you, so you cannot reply to it. No reply was sent.`,
      NO_EFFECTS
    )
  }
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
    ...mailSender(runtime, ctx, subject, from, mail)
  })
  db.inbox.markAsRead([original.id], { kind: 'reply' })
  if (!superseded || !result || typeof result !== 'object') {
    return result
  }
  const warnings = 'warnings' in result && Array.isArray(result.warnings) ? result.warnings : []
  return { ...result, warnings: [...warnings, superseded] }
}

const NO_EFFECTS = { effectsApplied: false } as const

/**
 * Who mail to a worker there comes from, as the server reads it: a worker of the same Run here mailing
 * its teammate is named, so the teammate's reply comes back to it; anything else goes as the Run's
 * coordinator's, so only that coordinator may send it.
 */
function mailSender(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  subject: RemoteSubject,
  from: string | undefined,
  values: Values
): Values {
  return coordinatorOr(
    runtime,
    ctx,
    subject,
    from,
    teammateSender(runtime, ctx, subject, from, values),
    `Only this Run's coordinator, or a worker of the Run sending status mail from its own terminal, mails ${String(values.to)} on its paired server. Nothing was sent.`
  )
}

/** The worker's identity when it may make the call, else the Run's coordinator's, else refused. */
function coordinatorOr(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  subject: RemoteSubject,
  from: string | undefined,
  worker: Values | undefined,
  refusal: string
): Values {
  if (worker) {
    return worker
  }
  const caller = declaredCaller(runtime, ctx, from)
  if (
    caller &&
    partyReadsMail(
      runtime.parts.orchestration.getOrchestrationDb(),
      `run:${subject.link.run_id}`,
      caller
    )
  ) {
    return {}
  }
  throw new OrchestrationError('forbidden', refusal, NO_EFFECTS)
}

/** The caller as this Orca's own commands know it: its session, or its declared (else attested)
 *  terminal, fenced by the terminal's attestation when it has one. */
function declaredCaller(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  from: string | undefined
): OrchestrationPartyIdentity | null {
  const session = ctx.orchestrationCaller?.kind === 'peer' ? undefined : ctx.orchestrationCaller
  const handle = from ?? ctx.orchestrationCompatibilityEvidence?.terminalHandle
  if (!handle && !session) {
    return null
  }
  return resolveOrchestrationCaller(runtime, {
    callerTerminalHandle: handle ?? '',
    callerEvidence: ctx.orchestrationCompatibilityEvidence,
    callerSession: session
  })
}

/** A worker of the same Run here mailing its teammate there, by its authenticated identity. */
function teammateSender(
  runtime: OrcaRuntimeService,
  ctx: RpcContext,
  subject: RemoteSubject,
  from: string | undefined,
  values: Values
): Values | undefined {
  const caller = authenticatedTeammateSender(
    runtime,
    ctx,
    from,
    ({ runId, dispatchId }) => runId === subject.link.run_id && dispatchId !== subject.dispatchId
  )
  return caller &&
    values.to === `dispatch:${subject.dispatchId}` &&
    (values.type ?? 'status') === 'status' &&
    LOCAL_ONLY_SEND_FIELDS.every((field) => values[field] === undefined || values[field] === false)
    ? { teammateFrom: `dispatch:${caller.dispatchId}` }
    : undefined
}
