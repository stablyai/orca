import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import {
  oweRemoteDispatchStop,
  remoteStopKey,
  type RemoteDispatchRow
} from '../../db/remote-owned/remote-dispatch-records'
import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import {
  retireNeverSentReservation,
  settleLostRemoteRetry,
  settleRemoteAttemptHere,
  type StartedDispatch
} from '../../db/remote-owned/remote-placements'
import { OrchestrationError } from '../../orchestration-error'
import type { RemoteForwardKey } from './remote-forward-caller'
import type { RemoteOwnedRuntime } from './remote-owned-calls'
import { failedStartOutcome, inServerTerms, serverNeverAnswered } from './remote-owned-answers'
import { sendOwedRemoteStop } from './remote-owed-actions'
import { remoteServerName } from './remote-owned-reads'
import { isRemoteStartBeingSent } from './remote-starts-being-sent'

const EndedWithoutResult = lazyZodSchema(() =>
  z.object({ state: z.enum(['failed', 'stopped', 'abandoned']) })
)
const StartRequest = lazyZodSchema(() =>
  z.object({ method: z.literal('orchestration.workerStart'), receipt: z.unknown() })
)
const NamedDispatch = lazyZodSchema(() => z.object({ dispatchId: z.string().min(1) }))
// The receipt of a start still running there.
const AcceptedStart = lazyZodSchema(() => z.object({ accepted: NamedDispatch }))
const LatestDispatch = lazyZodSchema(() =>
  z.object({ dispatch: z.object({ id: z.string().min(1) }) })
)

/** A stop is owed until the server proves it; the ordinary stop answers when it can, and the pull loop resends otherwise. */
export async function stopRemoteWorker(
  runtime: RemoteOwnedRuntime & {
    parts: { orchestration: Pick<RuntimeOrchestrationPart, 'ensureOrchestrationFederationRelay'> }
  },
  link: RemoteRunLinkRow,
  dispatchId: string,
  forward: RemoteForwardKey | undefined
): Promise<unknown> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const server = await remoteServerName(runtime, link.environment_id)
  const owed = oweRemoteDispatchStop(db, dispatchId, forward?.key ?? `stop:${randomUUID()}`)
  if (!owed) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Worker Dispatch ${dispatchId} was not found.`
    )
  }
  runtime.parts.orchestration.ensureOrchestrationFederationRelay(link.run_id)
  // The server knows this attempt by its stop key; the caller knows only its own request ID.
  const stopKey = forward && { key: remoteStopKey(owed.record), requestId: forward.requestId }
  try {
    return inServerTerms(await sendOwedRemoteStop(runtime, owed.record), {
      server,
      forward: stopKey,
      link
    })
  } catch (error) {
    if (!serverNeverAnswered(error)) {
      throw inServerTerms(error, { server, forward: stopKey, link })
    }
    let queued = false
    const settled = settleRemoteAttemptHere(db, dispatchId, 'stopped', (conversationId) => {
      queued = conversationId === link.conversation_id
    })
    if (!settled && !queued) {
      throw inServerTerms(error, { server, forward: stopKey, link })
    }
    return {
      dispatchId,
      state: 'stop_requested',
      server,
      next: settled
        ? `${server} did not answer, so its worker may still run there. Its Task is settled here, so it can be retried, and the stop is owed: this Orca sends it again until ${server} confirms the worker stopped.`
        : `${server} did not answer, so its helpers may still run there. The stop is owed: this Orca sends it again until ${server} confirms the worker and its helpers stopped.`
    }
  }
}

type CallServer = (
  method: string,
  values: Record<string, unknown>,
  forward?: RemoteForwardKey
) => Promise<unknown>

type AbandonedAttempt = Pick<RemoteDispatchRow, 'dispatch_id' | 'task_id'>

/**
 * What became of a lost retry of `dispatch`: the Dispatch the server started for it, 'never', or
 * undefined when still unknown. The abandon goes out under the retry's own key: a mismatch proves
 * the server already took it, and an answer that it cannot start there from now on. The server
 * forgets old keys, so the Task's latest Dispatch there tells whether it had started before.
 */
async function askAboutLostRetry(
  callServer: CallServer,
  { dispatch_id: dispatch, task_id: task }: AbandonedAttempt,
  key: string
): Promise<StartedDispatch | 'never' | undefined> {
  try {
    await callServer('orchestration.workerAbandon', { dispatch }, { key, requestId: key })
  } catch (error) {
    if (!(error instanceof OrchestrationError && error.code === 'request_mismatch')) {
      throw error
    }
    return askAboutTakenRetry(callServer, key)
  }
  const latest = LatestDispatch.safeParse(await callServer('orchestration.dispatchShow', { task }))
    .data?.dispatch.id
  if (latest === dispatch) {
    return 'never'
  }
  return latest ? { dispatchId: latest } : undefined
}

async function askAboutTakenRetry(
  callServer: CallServer,
  key: string
): Promise<StartedDispatch | undefined> {
  const request = StartRequest.safeParse(
    await callServer('orchestration.requestShow', { request: key })
  )
  const receipt = request.data?.receipt
  const running = AcceptedStart.safeParse(receipt)
  const named = running.success ? running.data.accepted : NamedDispatch.safeParse(receipt).data
  return named && { dispatchId: named.dispatchId, ...failedStartOutcome(receipt) }
}

/**
 * As a local abandon, nothing is stopped and the Task half runs here at once, so the Task can be
 * retried: when the server did not answer, or when it answered that the worker ended without
 * succeeding. After an answer, a result its queue brings home later still settles the Task. A lost
 * retry of the Dispatch is settled first.
 */
export async function abandonRemoteWorker(
  runtime: OrcaRuntimeService,
  link: RemoteRunLinkRow,
  attempt: AbandonedAttempt,
  forward: RemoteForwardKey | undefined,
  callServer: CallServer
): Promise<unknown> {
  const { dispatch_id: dispatchId, task_id: taskId } = attempt
  const db = runtime.parts.orchestration.getOrchestrationDb()
  let retry = retireNeverSentReservation(db, taskId, dispatchId)
  if (retry && isRemoteStartBeingSent(db, retry.request_key)) {
    // Not lost: asking under its key would cancel it.
    retry = undefined
  }
  let answer: unknown
  let unanswered: unknown
  try {
    if (retry) {
      const outcome = await askAboutLostRetry(callServer, attempt, retry.request_key)
      if (outcome) {
        settleLostRemoteRetry(db, retry, outcome)
      }
      if (outcome === 'never') {
        retry = undefined
      }
    }
    answer = await callServer('orchestration.workerAbandon', { dispatch: dispatchId }, forward)
  } catch (error) {
    // A retry that may be running there keeps the Task.
    if (!serverNeverAnswered(error) || retry) {
      throw error
    }
    unanswered = error
  }
  const ended = unanswered ? undefined : EndedWithoutResult.safeParse(answer).data
  if (unanswered || ended) {
    const how = ended ? { endedThere: ended.state } : 'abandoned'
    if (!settleRemoteAttemptHere(db, dispatchId, how) && unanswered) {
      throw unanswered
    }
  }
  if (!unanswered) {
    return answer
  }
  const server = await remoteServerName(runtime, link.environment_id)
  return {
    dispatchId,
    state: 'abandoned',
    alreadySettled: false,
    stale: false,
    processAction: 'none',
    warning: `${server} did not answer, so it was not told and its worker may still run there. The Task is settled here, so it can be retried; no process was stopped.`,
    residualResources: []
  }
}
