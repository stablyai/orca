import { errorMessage } from '#shared/errors/error-message'
import { z } from 'zod'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import type { OrchestrationDb } from '../db/orchestration-db'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { RemoteOwnedWorkerMail } from '../../../../shared/orchestration/remote-owned-wire'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import { OrchestrationError } from '../orchestration-error'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { callerDispatch, refuseOtherRunCaller } from './worker-transfer-endpoints'
import {
  MAX_SEND_FILES_PATHS,
  parseWorkerTransferTarget,
  WORKER_TRANSFER_MAX_BYTES_LIMIT
} from '../../../../shared/orchestration/transfer/worker-transfer-contract'
import { COORDINATOR_HOST_ID } from '../../../../shared/orchestration/hosts/host-registry-contract'
import type { SendFilesInput, ShareInput } from './worker-transfer-commands'

/** The payload key of a worker's transfer request a server queues home to its Run's coordinator. */
export const WORKER_TRANSFER_HOME_REQUEST_KEY = 'orcaWorkerTransfer'

// The limits of the share and send-files calls a worker on this Orca makes.
const Id = () => z.string().min(1).max(128)
const MaxBytes = () => z.number().int().min(1).max(WORKER_TRANSFER_MAX_BYTES_LIMIT).optional()
const HomeRequest = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('share'),
        dispatch: Id(),
        to: z.string().min(1).max(512).optional(),
        includeUncommitted: z.boolean().optional(),
        review: z.boolean().optional(),
        maxBytes: MaxBytes()
      })
      .strict(),
    z
      .object({
        kind: z.literal('send-files'),
        dispatch: Id(),
        to: z.string().min(1).max(512),
        paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_SEND_FILES_PATHS),
        maxBytes: MaxBytes()
      })
      .strict()
  ])
)
type HomeRequest = z.infer<typeof HomeRequest>

/** What a worker on a paired server is told: its coordinator runs the transfer. */
export type QueuedHomeTransfer = { queued: true; dispatch: string; messageId: string }

type Caller = Pick<RpcContext, 'orchestrationCaller'>

/**
 * On a paired server: a worker of a Run another Orca coordinates asks for a transfer. Only that
 * coordinator moves its Run's work, and the server cannot call it, so the request goes home in the
 * Run's queue like the worker's other mail. Null when the source is no such worker.
 */
export function queueTransferHome(
  runtime: OrcaRuntimeService,
  ctx: Caller,
  input: ({ kind: 'share' } & ShareInput) | ({ kind: 'send-files' } & SendFilesInput)
): QueuedHomeTransfer | null {
  const db = runtime.getOrchestrationDb()
  const caller = callerDispatch(runtime, ctx, input.from)
  const source = input.dispatch ?? caller?.dispatchId
  const dispatch = source ? db.dispatches.getDispatchContextById(source) : undefined
  const peerRun = dispatch ? db.peerRuns.getPeerRun(dispatch.run_id) : undefined
  if (!source || !dispatch || peerRun?.state !== 'open') {
    return null
  }
  refuseOtherRunCaller(runtime, ctx, input.from, dispatch.run_id)
  if (caller && caller.dispatchId !== source) {
    throw new OrchestrationError(
      'forbidden',
      `From this computer a worker moves only its own work, not ${source}'s. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const { from, ...rest } = input
  const request = HomeRequest.parse({ ...rest, dispatch: source })
  refuseOtherHost(request.to)
  const session = ctx.orchestrationCaller?.orcaSessionId
  const sender =
    from ??
    (session ? `${ORCA_SESSION_ADDRESS_PREFIX}${session}` : undefined) ??
    dispatch.assignee_handle ??
    `dispatch:${source}`
  const row = db.messages.insertMessage({
    from: sender,
    to: `run:${dispatch.run_id}`,
    type: 'status',
    subject: `${request.kind} from ${source} to ${request.to ?? 'its parent worker'}`,
    body: `${source} asked its coordinator to run this ${request.kind}.`,
    payload: JSON.stringify({ [WORKER_TRANSFER_HOME_REQUEST_KEY]: request }),
    runId: dispatch.run_id,
    senderDispatchId: source
  })
  return { queued: true, dispatch: source, messageId: row.id }
}

/** The request a pulled worker mail carries, when its worker is one this link placed there. */
export function readTransferHomeRequest(
  db: OrchestrationDb,
  item: { conversationId: string; kind?: string; payload: string }
): { request: HomeRequest; runId: string; from: string } | null {
  if (item.kind !== undefined && item.kind !== 'worker_mail') {
    return null
  }
  const mail = RemoteOwnedWorkerMail.safeParse(safeJson(item.payload))
  const carried = mail.success ? safeJson(mail.data.message.payload) : null
  const raw =
    carried && typeof carried === 'object' && WORKER_TRANSFER_HOME_REQUEST_KEY in carried
      ? carried[WORKER_TRANSFER_HOME_REQUEST_KEY]
      : undefined
  const request = raw === undefined ? null : HomeRequest.safeParse(raw)
  const link = getRemoteRunLink(db, item.conversationId)
  if (!mail.success || !request?.success || !link || link.state !== 'open') {
    return null
  }
  // Only the sending worker's own work, and only a worker the server runs for this Run.
  const source = getRemoteDispatch(db, request.data.dispatch)
  if (
    mail.data.dispatchId !== request.data.dispatch ||
    source?.conversation_id !== item.conversationId
  ) {
    return null
  }
  return { request: request.data, runId: link.run_id, from: mail.data.message.from }
}

/** On the coordinator, after the request's mail was imported once: run it as the Run's coordinator. */
export function runTransferHomeRequest(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  item: { conversationId: string; kind?: string; payload: string }
): Promise<void> | undefined {
  const read = readTransferHomeRequest(db, item)
  if (!read) {
    return undefined
  }
  const { request, runId, from } = read
  return (async () => {
    refuseOtherHost(request.to)
    const commands = await import('./worker-transfer-commands')
    // The coordinator's own authority: the request already passed the Run check where it was filed.
    const none: Caller = { orchestrationCaller: undefined }
    if (request.kind === 'share') {
      const { kind: _kind, ...share } = request
      await commands.shareWorkerCommits(runtime, share, none)
    } else {
      const { kind: _kind, ...files } = request
      await commands.sendWorkerFiles(runtime, files, none)
    }
  })().catch((error: unknown) => {
    const why = errorMessage(error)
    db.messages.insertMessage({
      from,
      to: `run:${runId}`,
      type: 'escalation',
      subject: `${request.kind} from ${request.dispatch} failed`,
      body: `Orca could not run the ${request.kind} ${request.dispatch} asked for: ${why}`,
      runId
    })
    runtime.notifyMessageArrived(`run:${runId}`, 'escalation')
  })
}

/** From a server, a worker's work goes to this Orca or a worker of its Run, never a link to another host. */
function refuseOtherHost(to: string | undefined): void {
  const target = to === undefined ? null : parseWorkerTransferTarget(to)
  if (target?.kind === 'host' && target.host !== COORDINATOR_HOST_ID) {
    throw new OrchestrationError(
      'forbidden',
      `A worker on a paired server sends to host:${COORDINATOR_HOST_ID} or a worker of its Run, not ${to}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

function safeJson(value: string | null): unknown {
  if (value === null) {
    return null
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
