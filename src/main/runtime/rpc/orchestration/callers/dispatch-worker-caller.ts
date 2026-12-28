import { createHash } from 'node:crypto'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { dispatchReadsMail } from '../../../orchestration/db/dispatch-mailbox-selection'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { orchestrationDbClassLoading } from '../../../orchestration/db/orchestration-db-class'
import type { DispatchContextRow } from '../../../orchestration/db/orchestration-records'
import { isEquivalentPaneKey } from '../../../orchestration/db/pane-key-match'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  DISPATCH_WORKER_CALLER_PARAMS,
  DISPATCH_WORKER_METHODS
} from '../../callers/dispatch-worker-methods'
import type { RpcRequest, RpcResponse } from '../../core'
import { parseObjectPayload } from '../../methods/orchestration/messaging/message-payload'
import { mapDispatcherError } from '../../responses/dispatcher-error-response'
import { errorResponse } from '../../responses/rpc-response'

type Params = Record<string, unknown>

const NO_EFFECTS = { effectsApplied: false } as const
const OTHER_WORK = 'For work you were given here later, use the same command without as-worker.'
const STOP = `Stop working on it, unless it was given to you here again. ${OTHER_WORK}`
const UNKNOWN_CREDENTIAL =
  'No Dispatch goes with this worker credential, or none does any more. Use the same command without as-worker. No effects were applied.'
const REPORT_TYPES: ReadonlySet<unknown> = new Set(['status', 'escalation', 'worker_done'])
const REPORT_FIELDS: ReadonlySet<string> = new Set([
  'taskId',
  'dispatchId',
  'outcome',
  'filesModified',
  'reportPath'
])

type AdmittedCall = { request: RpcRequest; authenticatedCallerFingerprint?: string }

/** Rebuilds a worker's call from the Dispatch its credential is for: what it says of its caller is only a claim. */
export async function admitDispatchWorkerCall(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  signal?: AbortSignal
): Promise<AdmittedCall | { error: RpcResponse }> {
  const meta = { runtimeId: runtime.getRuntimeId() }
  try {
    await orchestrationDbClassLoading()
    const db = runtime.getExistingOrchestrationDbForReceipts()
    const holding = () => db?.dispatchCredentials.getDispatchesByCapability(request.authToken) ?? []
    const handle = holding()[0]?.assignee_handle
    if (
      handle &&
      DISPATCH_WORKER_METHODS.get(request.method)?.caller &&
      (runtime.getTerminalPaneKey(handle) === null ||
        runtime.getTerminalProcessIncarnation(handle) === null)
    ) {
      // A starting Orca may not have this terminal back yet, and its Dispatch can close meanwhile.
      await runtime.startupWorkerAuthority.wait([signal])
    }
    const held = holding()
    return db && held.length > 0
      ? bindToDispatch(runtime, db, held, request)
      : { error: errorResponse(request.id, meta, 'unauthorized', UNKNOWN_CREDENTIAL, NO_EFFECTS) }
  } catch (error) {
    return { error: mapDispatcherError(request, meta, error) }
  }
}

function bindToDispatch(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  held: readonly DispatchContextRow[],
  request: RpcRequest
): AdmittedCall {
  const { method } = request
  const allowed = DISPATCH_WORKER_METHODS.get(method)
  if (!allowed) {
    throw refused(`Method '${method}' is not available to a worker's dispatch credential.`)
  }
  const params = takenParams(method, allowed.takes, request.params)
  const report = method === 'orchestration.send' ? readReport(params) : undefined
  const requestId = request.orchestrationRequestId
  if (requestId !== undefined && typeof requestId !== 'string') {
    throw refused('A request ID is a string.')
  }
  assertNamesItself(runtime, db, held, request.params, allowed.caller?.handle)
  const { dispatch, recorded } = selectDispatch(db, held, {
    dispatchId: report ? report.dispatchId : params.dispatch,
    taskId: report ? report.taskId : method === 'orchestration.taskUpdate' ? params.id : undefined,
    requestId: method === 'orchestration.requestShow' ? params.request : requestId
  })
  // The one retry that outlives its Dispatch: a worker_done already recorded returns its own receipt.
  const repeats = recorded && params.type === 'worker_done'
  if (!dispatchReadsMail(dispatch) && !allowed.afterClose && !repeats) {
    throw closed(db, dispatch, held.find(dispatchReadsMail), recorded ? requestId : undefined)
  }
  let evidence: OrchestrationCompatibilityEvidence | undefined
  if (allowed.caller) {
    evidence = workerEvidence(dispatch)
    params[allowed.caller.handle] = evidence.terminalHandle
    if (allowed.caller.pane) {
      params[allowed.caller.pane] = evidence.paneKey
    }
  }

  if (report) {
    // The Dispatch it names stays as named: a request ID reused for another one is no replay.
    params.payload = JSON.stringify({
      taskId: dispatch.task_id,
      dispatchId: dispatch.id,
      ...report
    })
  } else if (method === 'orchestration.ask') {
    params.wait = false
  } else if (method === 'orchestration.check') {
    params.dispatch = dispatch.id
  } else if (method === 'orchestration.reply') {
    assertOwnMail(db, held, params.id)
  }
  return {
    request: {
      id: request.id,
      authToken: request.authToken,
      method,
      params,
      orchestrationContractVersion: request.orchestrationContractVersion,
      orchestrationRequestId: requestId,
      orchestrationCompatibilityEvidence: evidence,
      expectedRuntimeSource: request.expectedRuntimeSource
    },
    authenticatedCallerFingerprint: receiptFingerprint(dispatch.id)
  }
}

function takenParams(method: string, takes: readonly string[], sent: unknown): Params {
  const taken: Params = {}
  for (const [name, value] of Object.entries(sent ?? {})) {
    if (takes.includes(name)) {
      taken[name] = value
    } else if (!DISPATCH_WORKER_CALLER_PARAMS.has(name)) {
      throw refused(`A worker's dispatch credential cannot set '${name}' on ${method}.`)
    }
  }
  return taken
}

/** Shells in a tmux server all get the credential of the worker whose terminal started that server. */
function assertNamesItself(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  held: readonly DispatchContextRow[],
  sent: unknown,
  caller: string | undefined
): void {
  const name = Object.entries(sent ?? {}).find(([param]) => param === caller)?.[1]
  // The CLI sends 'self' for a command that names nobody.
  if (name === undefined || name === 'self') {
    return
  }
  const paneKey = runtime.getTerminalPaneKey(String(name))
  const isOwn = (own: DispatchContextRow): boolean => {
    const effects: { role?: string; id?: string }[] = JSON.parse(
      db.workerDispatches.getWorkerDispatch(own.id)?.effects ?? '[]'
    )
    return (
      name === own.assignee_handle ||
      name === `dispatch:${own.id}` ||
      // A restarted Orca can rename the terminal it is in, and its mail notice then says the new name.
      Boolean(
        own === held[0] && paneKey && isEquivalentPaneKey(paneKey, own.assignee_pane_key ?? '')
      ) ||
      // Resumed after a reboot, it still goes by the terminal in its brief.
      effects.some(({ role, id }) => role === 'agent' && id === name)
    )
  }
  if (!held.some(isOwn)) {
    throw refused(
      `This shell has the credential of Dispatch ${held[0].id}, whose worker is not ${name}. Use the name your brief gives you, and run the command in your own terminal: in a tmux server, every shell has the credential of the worker that started it.`
    )
  }
}

function readReport(params: Params): Params {
  if (!REPORT_TYPES.has(params.type ?? 'status')) {
    throw refused(
      "A worker's dispatch credential sends only status, escalation or worker_done; as-worker ask asks a question."
    )
  }
  const fields = parseObjectPayload(String(params.payload ?? ''), () => {
    throw refused('A worker report payload must be a JSON object.')
  })
  const unknown = Object.keys(fields).find((name) => !REPORT_FIELDS.has(name))
  if (unknown !== undefined) {
    throw refused(`A worker report payload cannot set '${unknown}'.`)
  }
  // Without it, a late report could settle the follow-up this process took since.
  if (params.type === 'worker_done' && fields.dispatchId === undefined) {
    throw refused('worker_done must name its Dispatch (--dispatch-id).')
  }
  return fields
}

/** Follow-ups in one process share its credential, so a call may name which of them it is about. */
function selectDispatch(
  db: OrchestrationDb,
  held: readonly DispatchContextRow[],
  { dispatchId, taskId, requestId }: { dispatchId: unknown; taskId: unknown; requestId: unknown }
): { dispatch: DispatchContextRow; recorded: boolean } {
  // A follow-up's worker may still quote its earlier Task, so the Dispatch it names decides.
  const matching = held.filter((row) =>
    dispatchId === undefined
      ? taskId === undefined || row.task_id === taskId
      : row.id === dispatchId && held.some((own) => taskId === undefined || own.task_id === taskId)
  )
  if (matching.length === 0) {
    const [own] = held
    throw refused(
      `This credential reports only on Dispatch ${own.id} (Task ${own.task_id}). ${OTHER_WORK}`
    )
  }
  const receiptOf = ({ id }: DispatchContextRow) =>
    typeof requestId === 'string'
      ? db.mutationReceipts.getMutationReceipt(receiptFingerprint(id), requestId)
      : undefined
  // A retry belongs to the Dispatch that keeps its receipt, even after a follow-up began.
  const dispatch = held.find(receiptOf) ?? matching[0]
  // One only begun, when Orca stopped in the middle of it, is no record.
  return { dispatch, recorded: receiptOf(dispatch)?.state === 'completed' }
}

/** Plain mail may be answered by anyone (reply-access.ts), so the worker answers only its own. */
function assertOwnMail(
  db: OrchestrationDb,
  held: readonly DispatchContextRow[],
  id: unknown
): void {
  const to = typeof id === 'string' ? db.inbox.getMessageById(id)?.to_handle : undefined
  // Only the newest Dispatch names the terminal the worker is in; an earlier one's may be in other use.
  if (to !== held[0].assignee_handle && !held.some((own) => to === `dispatch:${own.id}`)) {
    throw refused('That message was not sent to this worker, so it cannot answer it.')
  }
}

/** The Dispatch's terminal, as the worker's own command would attest it. */
function workerEvidence(dispatch: DispatchContextRow): OrchestrationCompatibilityEvidence {
  if (!dispatch.assignee_handle) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Orca has not attached the worker of Dispatch ${dispatch.id}. If it is still starting, try again in a moment. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return {
    terminalHandle: dispatch.assignee_handle,
    paneKey: dispatch.assignee_pane_key ?? undefined
  }
}

function receiptFingerprint(dispatchId: string): string {
  return createHash('sha256').update(`dispatch-worker-v1\0${dispatchId}`).digest('hex')
}

function refused(reason: string): OrchestrationError {
  return new OrchestrationError('forbidden', `${reason} No effects were applied.`, NO_EFFECTS)
}

function closed(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  open: DispatchContextRow | undefined,
  recordedRequestId: string | undefined
): OrchestrationError {
  const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
  const reported = worker?.stage === 'settled'
  return new OrchestrationError(
    'dispatch_inactive',
    `Dispatch ${dispatch.id} (Task ${dispatch.task_id}, ${worker?.state ?? dispatch.status}) takes no more reports from its worker${reported ? '; your worker_done for it is recorded' : ''}. No effects were applied.`,
    {
      ...NO_EFFECTS,
      reportRecorded: reported,
      nextSteps: [
        ...(recordedRequestId
          ? [
              `That request ID is already recorded; \`orca orchestration as-worker request-show --request ${recordedRequestId}\` shows for what.`
            ]
          : []),
        ...(open
          ? [`Your open Dispatch is ${open.id} (Task ${open.task_id}); name those to report on it.`]
          : [reported ? OTHER_WORK : STOP])
      ]
    }
  )
}
