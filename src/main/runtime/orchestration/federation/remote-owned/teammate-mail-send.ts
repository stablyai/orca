import { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { OrchestrationError } from '../../orchestration-error'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { partyReadsMail } from '../../addressing/role-mailbox-reader'
import { authenticatedTeammateSender } from './teammate-sender-identity'
import { admitRelayedTeammate } from './relayed-teammate-admission'
import type { SendRecipientWarning } from '../../../rpc/methods/orchestration/messaging/send-recipient-warning'
import type { SendParams } from '../../../rpc/methods/orchestration/messaging/send-params'

/** The payload key of a worker's mail to a teammate on another host, which a server queues home. */
export const TEAMMATE_MAIL_KEY = 'orcaTeammateMail'
export const DISPATCH_PREFIX = 'dispatch:'
const NO_EFFECTS = { effectsApplied: false } as const

export const TeammateMail = lazyZodSchema(() =>
  z
    .object({
      to: z.string().regex(/^dispatch:[^\s:]{1,128}$/),
      subject: z.string().max(10_000),
      body: z.string().max(1_000_000).optional(),
      priority: z.enum(['normal', 'high', 'urgent']).optional(),
      threadId: z.string().min(1).max(512).optional()
    })
    .strict()
)
export type TeammateMail = z.infer<typeof TeammateMail>

export type QueuedTeammateMail = {
  message: { id: string; to: string }
  warnings: SendRecipientWarning[]
}

/**
 * On a paired server: a worker of a Run another Orca coordinates mails `dispatch:<id>` of no worker
 * here, so a teammate on another host. The server cannot reach that host, so the mail goes home in
 * the Run's queue, and the coordinator delivers it where the teammate runs. Undefined when this is
 * no such send, so the ordinary send answers it.
 */
export function queueTeammateMailHome(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  send: {
    from: string | undefined
    to: string | undefined
    type: string | undefined
    /** Fields of the send no other host can read (a payload, an item, files, --for, --interrupt). */
    localOnly: string[]
    mail: Omit<TeammateMail, 'to'>
    /** The mail this send replies to, which only its reader may answer. */
    replyTo?: MessageRow
  }
): QueuedTeammateMail | undefined {
  const { to } = send
  if (!to?.startsWith(DISPATCH_PREFIX) || ctx.orchestrationCaller?.kind === 'peer') {
    return undefined
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const target = to.slice(DISPATCH_PREFIX.length)
  if (
    db.dispatches.getDispatchContextById(target) ||
    db.federatedDispatches.getFederatedDispatch(target) ||
    getRemoteDispatch(db, target)
  ) {
    return undefined
  }
  const sender = authenticatedTeammateSender(
    runtime,
    ctx,
    send.from,
    ({ runId }) => db.peerRuns.getPeerRun(runId)?.state === 'open'
  )
  if (!sender) {
    return undefined
  }
  if (send.replyTo && !partyReadsMail(db, send.replyTo.to_handle, sender.identity)) {
    throw new OrchestrationError(
      'forbidden',
      `${send.replyTo.id} was not sent to you, so you cannot reply to it. No reply was sent.`,
      NO_EFFECTS
    )
  }
  if ((send.type ?? 'status') !== 'status' || send.localOnly.length > 0) {
    throw new OrchestrationError(
      'invalid_argument',
      `${to} runs on another host, so this mail goes through your coordinator, which carries a status mail's subject and body only${send.localOnly.length > 0 ? `, not ${send.localOnly.join(', ')}` : ''}. Send --type status; your teammate answers with orchestration reply --id. Nothing was sent.`,
      NO_EFFECTS
    )
  }
  const mail = TeammateMail.parse({ ...send.mail, to })
  const row = db.messages.insertMessage({
    from: sender.identity.address,
    to: `run:${sender.runId}`,
    type: 'status',
    subject: `Mail from ${sender.dispatchId} to ${to}: ${mail.subject}`,
    body: `${sender.dispatchId} asked its coordinator to deliver this mail to ${to} on another host.`,
    payload: JSON.stringify({ [TEAMMATE_MAIL_KEY]: mail }),
    runId: sender.runId,
    senderDispatchId: sender.dispatchId
  })
  return {
    message: { id: row.id, to },
    warnings: [
      {
        code: 'recipient_delivery_unknown',
        recipient: to,
        message: `${to} is not on this host, so your coordinator delivers this mail and confirms it: if no worker ${to} works in your Run, or it cannot be reached, a status mail tells you.`
      }
    ]
  }
}

type TeammateSendParams = Pick<
  z.infer<typeof SendParams>,
  'from' | 'to' | 'type' | 'subject' | 'body' | 'priority' | 'threadId' | 'teammateFrom'
> &
  Partial<Record<(typeof LOCAL_ONLY_SEND_FIELDS)[number], unknown>>

/** Fields of a send no other host can read. */
export const LOCAL_ONLY_SEND_FIELDS = [
  'payload',
  'item',
  'chat',
  'files',
  'forQuestion',
  'interrupt'
] as const

/** A send of teammate mail: queued home from a paired server's worker, or, from the Run's
 *  coordinator, delivered here from the worker on another host it names. */
export async function teammateSend(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  params: TeammateSendParams
): Promise<QueuedTeammateMail | undefined> {
  const send = {
    from: params.from,
    to: params.to,
    type: params.type,
    localOnly: LOCAL_ONLY_SEND_FIELDS.filter(
      (field) => params[field] !== undefined && params[field] !== false
    ),
    mail: {
      subject: params.subject,
      body: params.body || undefined,
      priority: params.priority,
      threadId: params.threadId
    }
  }
  if (params.teammateFrom === undefined) {
    return queueTeammateMailHome(runtime, ctx, send)
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { to, runId } = admitTeammateFrom(db, ctx, { ...send, teammateFrom: params.teammateFrom })
  const row = await deliverTeammateMailHere(
    runtime,
    db,
    { ...send.mail, to },
    params.teammateFrom,
    runId
  )
  return { message: { id: row.id, to: row.to_handle }, warnings: [] }
}

/** Teammate mail to a worker of this Orca, from `dispatch:<id>` of its teammate on another host. */
export async function deliverTeammateMailHere(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  mail: TeammateMail,
  from: string,
  runId: string,
  id?: string
): Promise<MessageRow> {
  const [
    { resolveDeliverableLocalDispatch },
    { planWorkerFollowUp },
    { continueUnreadWorkerMail }
  ] = await Promise.all([
    import('../../../rpc/methods/orchestration/messaging/send-dispatch-target'),
    import('../../../rpc/methods/orchestration/messaging/worker-follow-up'),
    import('../../../rpc/methods/orchestration/messaging/settled-worker-follow-through')
  ])
  const addressed = mail.to.slice(DISPATCH_PREFIX.length)
  // On the coordinator a finished worker's mail continues on its next Dispatch of the same task, as
  // a send's does; a host starts follow-ups only for its Run's coordinator.
  const plan = db.peerRuns.getPeerRun(runId) ? undefined : planWorkerFollowUp(db, addressed)
  const deliverable =
    plan?.kind === 'start'
      ? { to: mail.to, runId: undefined }
      : resolveDeliverableLocalDispatch(runtime, db, plan?.dispatchId ?? addressed, {
          address: from,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: null
        })
  const row = db.messages.insertMessage({
    id,
    from,
    to: deliverable.to,
    subject: mail.subject,
    body: mail.body,
    type: 'status',
    priority: mail.priority,
    threadId: mail.threadId,
    runId: deliverable.runId ?? runId
  })
  runtime.parts.mail.notifyMessageArrived(row.to_handle, row.type)
  if (plan?.kind === 'start') {
    continueUnreadWorkerMail(runtime, db, addressed)
  }
  return row
}

/**
 * On the host a teammate's mail is delivered to: only the paired Orca coordinating the Run here
 * names the worker on another host it relays from, and only for a status mail to a worker of that
 * Run here, whose address and Run it returns.
 */
function admitTeammateFrom(
  db: OrchestrationDb,
  ctx: Pick<RpcContext, 'orchestrationCaller'>,
  send: { teammateFrom: string; to?: string; type?: string; localOnly: readonly string[] }
): { to: string; runId: string } {
  if (
    !send.to?.startsWith(DISPATCH_PREFIX) ||
    (send.type ?? 'status') !== 'status' ||
    send.localOnly.length > 0
  ) {
    throw new OrchestrationError(
      'forbidden',
      'Only the Run coordinator relays status mail from a worker on another host to a worker here. Nothing was sent.',
      NO_EFFECTS
    )
  }
  const runId = admitRelayedTeammate(db, ctx.orchestrationCaller, send.teammateFrom, [
    send.to.slice(DISPATCH_PREFIX.length)
  ])
  return { to: send.to, runId }
}
