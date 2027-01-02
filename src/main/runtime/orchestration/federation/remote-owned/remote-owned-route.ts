import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext, RpcMethod, RpcRequest } from '../../../rpc/core'
import {
  checkDeclaredOrchestrationAccess,
  type OrchestrationMethodAccessDeclaration
} from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import {
  assertListedRunExists,
  emptyWorkerListPage
} from '../../../rpc/methods/orchestration/worker/worker-list-method'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '#shared/orchestration/fleet/orchestration-fleet-projection'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { isOrchestrationMutation } from '#shared/orchestration/orchestration-rpc-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  getRemoteDispatch,
  getRemoteOwnedQuestion,
  recordRemoteAskMail
} from '../../db/remote-owned/remote-dispatch-records'
import { isPersonCaller } from '../../../rpc/methods/orchestration/access/worker-approval-access'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import {
  getOpenRemoteRunLink,
  getRemoteRunLink,
  type RemoteRunLinkRow
} from '../../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from './remote-owned-calls'
import {
  holdsLocalMutationReceipt,
  remoteForwardKey,
  resolveRequestShowForwardKey,
  type RemoteForwardKey
} from './remote-forward-caller'
import {
  answeredWorktreeId,
  inServerTerms,
  isSessionAddress,
  numberField,
  paramsForServer,
  stringField
} from './remote-owned-answers'
import { remoteWorkerShow, remoteServerName } from './remote-owned-reads'
import { refuseRemoteItemMail } from './remote-owned-item-mail'
import { OrchestrationError } from '../../orchestration-error'
import { nameRefusingComputer } from '../../../rpc/methods/orchestration/worker/start/launch/worker-agent-host-preflight'
import { refuseReplayOnly } from '../../db/mutation-receipts/replay-only-request'
import { latestRunLink, repairedListError } from './re-paired-run-list'
import { explainRemoteServerFailure } from './remote-server-unreachable'
import { gitHubOfRemoteStart } from '../../../../bots/github/worker-without-github'
import { serverOwnsPlacedWorkers, startRemoteOwnedWorker } from './remote-owned-start'
import {
  unlinkedOnPairedComputer,
  withQuestionLink
} from '../../../rpc/methods/orchestration/worker/start/worker-question-link'
import { abandonRemoteWorker, stopRemoteWorker } from './remote-owned-stop'

type Routed = { handled: false } | { handled: true; result: unknown }

const LOCAL: Routed = { handled: false }
// Long enough for a send that starts a follow-up worker there and waits for it to be ready.
const FORWARD_TIMEOUT_MS = 180_000
// A read gives up soon on a sleeping server, whose socket stays open.
const READ_TIMEOUT_MS = 5_000
// What `--on <server>` sends there; send and reply --on stay peer mail.
const SERVER_CALLS: ReadonlySet<string> = new Set([
  'orchestration.workerStart',
  'orchestration.workerList',
  'orchestration.requestShow'
])
// A start goes to a server only by --on; a remote Dispatch it names (--retry-of) stays this Orca's claim to check.
// A check reads mail on this Orca only: a server too old to know the Dispatch it names would take other mail.
const STAYS_HERE = new Set(['orchestration.workerStart', 'orchestration.check'])

type Values = Record<string, unknown>

/**
 * Before this Orca's receipts: a command about a worker a paired server owns runs there, by that
 * server's ordinary handler, as its Run's coordinator. The worker is found from the subjects the
 * method declares; the caller passes the method's one access check here first, as it would for a
 * worker of its own. A paired Orca's calls always run here: pairing is one-way.
 */
export async function routeRemoteOwnedCall(
  runtime: OrcaRuntimeService,
  method: RpcMethod,
  request: RpcRequest,
  params: unknown,
  ctx: RpcContext
): Promise<Routed> {
  const access = method.orchestrationAccess
  if (!access || access.kind === 'localOnly' || ctx.orchestrationCaller?.kind === 'peer') {
    return LOCAL
  }
  const values: Values = params && typeof params === 'object' ? { ...params } : {}
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const subject = STAYS_HERE.has(request.method) ? undefined : remoteSubject(db, access, values)
  if (!subject) {
    const on = access.server && stringField(values, access.server)
    return on === undefined ? LOCAL : routeServerCall(runtime, request, access, values, ctx, on)
  }
  checkDeclaredOrchestrationAccess(access, params, ctx)
  // The forward carries the ordinary contract, so the server would run a missing receipt anew.
  refuseReplayOnly(request)
  await refuseRemoteItemMail(runtime, request, subject, values)
  const record = subject.dispatchId ? getRemoteDispatch(db, subject.dispatchId) : undefined
  if (request.method === 'orchestration.workerShow' && record) {
    // A status read is this Orca's record, never a call there: instant whatever the server is doing.
    return { handled: true, result: await remoteWorkerShow(runtime, record) }
  }
  const forward = remoteForwardKey(
    runtime,
    ctx,
    access.caller && stringField(values, access.caller),
    request.orchestrationRequestId
  )
  if (request.method === 'orchestration.workerStop' && subject.dispatchId) {
    return {
      handled: true,
      result: await stopRemoteWorker(runtime, subject.link, subject.dispatchId, forward)
    }
  }
  if (request.method === 'orchestration.workerAbandon' && record) {
    return {
      handled: true,
      result: await abandonRemoteWorker(
        runtime,
        subject.link,
        record,
        forward,
        (method, sent, sentAs) => forwardToLink(runtime, subject, method, access, sent, sentAs)
      )
    }
  }
  const person = request.method === 'orchestration.approvalAnswer' && isPersonCaller(ctx)
  const res = await forwardToLink(runtime, subject, request.method, access, values, forward, person)
  // Neither a reply nor a send runs this Orca's own method, so what it does to a question is recorded here.
  const isReply = request.method === 'orchestration.reply'
  const isMail = request.method === 'orchestration.send' && values.type !== 'question'
  const about = isReply ? subject.questionId : isMail ? stringField(values, 'threadId') : undefined
  if (about) {
    const sent = { dispatchId: subject.dispatchId, from: stringField(values, 'from') }
    recordRemoteAskMail(db, about, isReply ? undefined : sent)
  }
  const forQuestion =
    request.method === 'orchestration.send' ? stringField(values, 'forQuestion') : undefined
  return {
    handled: true,
    result: forQuestion ? withQuestionLink(unlinkedOnPairedComputer(forQuestion), res) : res
  }
}

/** `--on <server>`: a start, a list, or a receipt lookup there; send and reply --on to anything else stay peer mail. */
async function routeServerCall(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  access: OrchestrationMethodAccessDeclaration,
  values: Values,
  ctx: RpcContext,
  on: string
): Promise<Routed> {
  // A chat named by its session ID, or a bot item's start, is refused by the ordinary start before any server is asked.
  if (
    !SERVER_CALLS.has(request.method) ||
    isSessionAddress(values.terminal) ||
    stringField(values, 'origin') !== undefined
  ) {
    return LOCAL
  }
  checkDeclaredOrchestrationAccess(access, values, ctx)
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(on)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (request.method === 'orchestration.workerList') {
    const runId = stringField(values, 'run')
    const live = values.live === true
    // A Run lists what it placed there, as its coordinator; no Run lists the server as a whole.
    const latest = runId ? latestRunLink(db, runId, server.environmentId) : undefined
    if (latest?.state === 'closed') {
      throw repairedListError(server.name)
    }
    const link = latest?.state === 'open' ? latest : undefined
    if (runId && !link) {
      assertListedRunExists(db, runId)
      if (live && values.cursor !== undefined) {
        throw new OrchestrationError(
          'worker_list_cursor_expired',
          'This Run has no listing on the paired server. Restart without --cursor.'
        )
      }
      return {
        handled: true,
        result: {
          ...emptyWorkerListPage(numberField(values, 'limit') ?? ORCHESTRATION_FLEET_PAGE_MAX),
          ...(live ? { live: true } : {})
        }
      }
    }
    const forwarded = paramsForServer(access, values)
    try {
      const result = link
        ? await forwardToLink(runtime, { link }, request.method, access, values)
        : await runtime.parts.orchestration.callOrchestrationWorkerServer(
            server.environmentId,
            request.method,
            forwarded,
            READ_TIMEOUT_MS,
            undefined,
            { expectedEnvironmentPairingRevision: server.pairingRevision }
          )
      if (
        live &&
        !(result && typeof result === 'object' && 'live' in result && result.live === true)
      ) {
        throw new OrchestrationError(
          'incompatible_runtime',
          `The paired server ${server.name} does not support worker-list --live. Update it and retry.`
        )
      }
      return { handled: true, result }
    } catch (error) {
      const closed = link && getRemoteRunLink(db, link.conversation_id)?.state === 'closed'
      if (
        closed ||
        (error instanceof OrchestrationError && error.code === 'server_pairing_changed')
      ) {
        throw repairedListError(server.name)
      }
      throw error
    }
  }
  const requestId =
    request.method === 'orchestration.workerStart'
      ? request.orchestrationRequestId
      : stringField(values, 'request')
  // Local receipts and older paired servers stay on this Orca's ordinary path.
  if (holdsLocalMutationReceipt(db, ctx, requestId)) {
    return LOCAL
  }
  const startsWorker = request.method === 'orchestration.workerStart'
  // Only a status read went out.
  const onlyAsked = (error: unknown): never => {
    throw startsWorker ? inServerTerms(error, { server: server.name, neverSent: true }) : error
  }
  const gitHub = startsWorker
    ? await gitHubOfRemoteStart(runtime, server, stringField(values, 'from'), ctx, {
        retryOf: stringField(values, 'retryOf'),
        task: stringField(values, 'task')
      }).catch(onlyAsked)
    : {}
  // Such an order never takes the ordinary path, which would lose it.
  if (!gitHub.withoutGitHub && !(await serverOwnsPlacedWorkers(runtime, server).catch(onlyAsked))) {
    return LOCAL
  }
  if (request.method === 'orchestration.workerStart') {
    refuseReplayOnly(request)
    return {
      handled: true,
      result: await startRemoteOwnedWorker(
        runtime,
        WorkerStartParams.parse(values),
        ctx,
        request.orchestrationRequestId,
        gitHub
      )
    }
  }
  // The server keyed the request by this caller's scoped key, as the forward that sent it did.
  const forward = resolveRequestShowForwardKey(
    runtime,
    ctx,
    server.environmentId,
    requestId ?? randomUUID()
  )
  const answer = await runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    request.method,
    { request: forward.key },
    READ_TIMEOUT_MS,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )
  return { handled: true, result: inServerTerms(answer, { server: server.name, forward }) }
}

type RemoteSubject = { link: RemoteRunLinkRow; dispatchId?: string; questionId?: string }

/** The worker or question a call names, when a paired server owns it. Tasks stay in this Orca's graph. */
function remoteSubject(
  db: OrchestrationDb,
  access: OrchestrationMethodAccessDeclaration,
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
  return undefined
}

async function forwardToLink(
  runtime: OrcaRuntimeService,
  subject: RemoteSubject,
  method: string,
  access: OrchestrationMethodAccessDeclaration,
  values: Values,
  forward?: RemoteForwardKey,
  asPerson = false
): Promise<unknown> {
  const { link, dispatchId } = subject
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const server = await remoteServerName(runtime, link.environment_id)
  const params = paramsForServer(access, values)
  try {
    const answer = await callRemoteOwnedServer(runtime, link, {
      method,
      params,
      timeoutMs: isOrchestrationMutation(method, params) ? FORWARD_TIMEOUT_MS : READ_TIMEOUT_MS,
      ...(forward ? { requestId: forward.key } : {}),
      ...(asPerson ? { asPerson: true } : {}),
      whileLink: ['open']
    })
    seedNamedDispatches(db, subject, answer)
    return inServerTerms(answer, { server, forward, link })
  } catch (error) {
    const explained = explainRemoteServerFailure(error, { server, method, params, dispatchId })
    throw nameRefusingComputer(inServerTerms(explained, { server, forward, link }), server)
  }
}

/** A Dispatch the server's answer names (a follow-up it started for the subject) is its; record it
 *  so commands about it route there and it lists under the subject's chat. One the queue recorded
 *  first (an older server's, or a background-wait follow-up) gets what it is missing. */
function seedNamedDispatches(db: OrchestrationDb, subject: RemoteSubject, answer: unknown): void {
  const named: Values = answer && typeof answer === 'object' ? { ...answer } : {}
  const dispatchId = stringField(named, 'dispatchId')
  const taskId = stringField(named, 'taskId')
  if (!dispatchId || !taskId) {
    return
  }
  const seen = { taskId, dispatchId, worktreeId: answeredWorktreeId(answer) }
  const created = runLifecycleWriteTransaction(db.db, 'seed_remote_dispatch', () => {
    const open = getOpenRemoteRunLink(db, subject.link.conversation_id)
    const isNew = open !== undefined && !getRemoteDispatch(db, dispatchId)
    if (open) {
      adoptRemoteAttempt(db, open, { ...seen, earlierDispatchId: subject.dispatchId })
    }
    return isNew
  })
  if (created) {
    db.crewChanges.notify()
  }
}
