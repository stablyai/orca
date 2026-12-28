import { botBudgetRemoteSourceId } from '#shared/bots/bot-budget-remote-source'
import { remoteStartTaskCreation, remoteOwnedStartPayload } from './remote-owned-start-payload'
import { settleReplacedBotBudgetRemoteStart } from '../../../bot-budget-active-work'
import {
  assertRemoteOwnedFreshStart,
  serverStartOptions,
  adoptedTaskId,
  StartedOnServer
} from './remote-owned-start-protocol'
import { recordBotBudgetUnstartedWork } from '../../../bot-budget-unstarted-work'
import { admitRemoteBudget } from '../../../bot-budget-worker-launch'
import { remoteOwnedKeepOpen } from './remote-owned-keep-open'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { prepareCodeWorkTip } from '../../../rpc/methods/orchestration/worker/start/worker-code-work-tip'
import { prepareWorkerStart } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import {
  callRemoteStartWithRetryLaunchFallback,
  prepareRemoteOwnedRetryLaunch,
  withRemoteStartWarning
} from '../../../rpc/methods/orchestration/worker/start/worker-retry-launch-defaults'
import { resolveFederatedWorkerStartBudgets } from '../../../rpc/methods/orchestration/worker/start/launch/worker-start-budgets'
import { OrchestrationError } from '../../orchestration-error'
import { nameRefusingComputer } from '../../../rpc/methods/orchestration/worker/start/launch/worker-agent-host-preflight'
import { prepareWorkerStartCard } from '../../workers/launch/worker-start-card'
import { workerLaunchAgent } from '../../workers/launch/worker-launch-observation'
import type { OrchestrationWorkerServer } from '../environment-transport'
import {
  recordRemoteStart,
  reserveRemotePlacement,
  releaseRemotePlacement
} from '../../db/remote-owned/remote-placements'
import {
  refuseTaskOfClosedPairing,
  markRemotePlacementNeverSent
} from '../../db/remote-owned/remote-placement-hold'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { attemptHereRetriedOnServer, withQuestionLeftHere } from './remote-owned-local-retry'
import { serverSupports } from './remote-owned-capabilities'
import { callRemoteOwnedServer } from './remote-owned-calls'
import { resendLostStart } from './resend-lost-start'
import { resolveRemoteOwnedWorktreeLinkage } from '../cross-machine-child-parent'
import { remoteForwardKey } from './remote-forward-caller'
import { resolveDispatchCreator } from '../../../rpc/methods/orchestration/runs/dispatch-creator'
import {
  answeredWorktreeId,
  errorData,
  failedBeforeSending,
  requestNeverLeft,
  inServerTerms,
  serverNeverAnswered,
  failedStartOutcome
} from './remote-owned-answers'
import type { OrchestrationDb } from '../../db/orchestration-db'

type StartParams = z.infer<typeof WorkerStartParams>
type StartContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
>

/** Whether the server runs the workers placed on it as its own; an older one keeps today's remote attachments. */
export async function serverOwnsPlacedWorkers(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer
): Promise<boolean> {
  return serverSupports(runtime, server, ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY)
}

/** The lineage a start carries to the server: only when its caller is in one and the server takes it.
 *  An older server would ignore it and keep its own settings, as before. */
export async function forwardedChatLineage(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  params: StartParams,
  caller: StartContext['orchestrationCaller'],
  server: OrchestrationWorkerServer
): Promise<{ chatLineage?: true }> {
  return startsInChatLineage(runtime, db, params, caller) &&
    (await serverSupports(runtime, server, ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY))
    ? { chatLineage: true }
    : {}
}

export { serverStartOptions } from './remote-owned-start-protocol'

/**
 * worker-start --on a server that owns its workers: the Task stays in this Orca's graph, and the
 * server starts an ordinary worker for it as the Run's coordinator. Synchronous, launch then
 * record: the Task is reserved for the server first, and becomes its attempt once it answers.
 */
export async function startRemoteOwnedWorker(
  runtime: OrcaRuntimeService,
  startParams: StartParams,
  ctx: StartContext,
  callerRequestId: string | undefined
): Promise<unknown> {
  assertRemoteOwnedFreshStart(startParams)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const attemptHere = attemptHereRetriedOnServer(db, startParams.retryOf)
  const { params, coordinator, bindRun, helperCreator, taskDeps, existingTask, withRun } =
    await prepareWorkerStart(startParams, ctx)
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.on!)
  const launch = await prepareRemoteOwnedRetryLaunch(params, server.name, () =>
    serverSupports(runtime, server, ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY)
  )
  // Carries cross-store parent (`new-child`) and durable `botOwner` (`new-child` / `new-top-level`).
  const remoteLinkage = await resolveRemoteOwnedWorktreeLinkage(
    runtime,
    runtime.parts.projects,
    params.worktree,
    params.from,
    ctx.orchestrationCaller
  )
  const lineage = await forwardedChatLineage(runtime, db, params, ctx.orchestrationCaller, server)
  const withCodeWorkTip = await prepareCodeWorkTip(ctx)
  const budgetBotIds = await admitRemoteBudget(runtime, coordinator, params, helperCreator)
  const startCard = await prepareWorkerStartCard(runtime, ctx.orchestrationCaller)
  const { run } = bindRun()
  // An older CLI sends no request ID; the start still runs, but a retry cannot find it.
  const forward = remoteForwardKey(runtime, ctx, params.from, callerRequestId ?? randomUUID())!
  const taskId = existingTask?.id ?? adoptedTaskId(forward.key)
  const budgets = resolveFederatedWorkerStartBudgets(params.timeoutMs)
  // Before any link is written: a Task an earlier pairing with this server placed is not reused there.
  refuseTaskOfClosedPairing(db, taskId, server)
  const link = openRemoteRunLink(db, run.id, server, (handle, type) =>
    runtime.parts.mail.notifyMessageArrived(handle, type)
  )
  const remoteIdentity = { taskId, requestKey: forward.key, conversationId: link.conversation_id }
  if (existingTask) {
    await settleReplacedBotBudgetRemoteStart(runtime, db, remoteIdentity)
  }
  const { task, nothingSent, sendAttempt, claimSend } = reserveRemotePlacement(db, {
    link,
    taskId,
    requestKey: forward.key,
    retryOf: params.retryOf,
    retriesAttemptHere: attemptHere !== undefined,
    creator: resolveDispatchCreator(runtime, params.from, ctx.orchestrationCaller),
    create: remoteStartTaskCreation(
      params,
      Boolean(existingTask),
      taskDeps,
      coordinator,
      run.consumer_generation
    )
  })
  // Its queue has a reader from the start, so mail sent before the answer still comes home.
  runtime.parts.orchestration.ensureOrchestrationFederationRelay(run.id)
  const { retryOf: _retryOf, ...options } = serverStartOptions(launch.params)
  // Read before the wait: the server cannot tell a bot's worker from a person's, and the
  // coordinator's own Dispatch may settle while the server starts this one.
  const keepOpenByDefault = remoteOwnedKeepOpen(
    runtime,
    params.worktree,
    coordinator,
    helperCreator?.id
  )
  const baseParams = {
    ...remoteOwnedStartPayload(options, params.retryOf, task, attemptHere !== undefined),
    ...remoteLinkage,
    ...lineage
  }
  let retryWarning = launch.warning
  let receipt: unknown
  let sent = false
  let cleanup: (() => Promise<void>) | undefined
  try {
    cleanup = await recordBotBudgetUnstartedWork(
      runtime,
      budgetBotIds,
      botBudgetRemoteSourceId(remoteIdentity),
      { now: Date.now(), incarnation: String(sendAttempt) }
    )
    await admitRemoteBudget(runtime, coordinator, params, helperCreator)
    const called = await callRemoteStartWithRetryLaunchFallback({
      inherited: params.inheritedLaunchPreferences,
      retryWorktree: params,
      model: options.model,
      effort: options.effort,
      send: ({ model, effort }) =>
        resendLostStart(budgets.attachDeadlineMs, (timeoutMs) => {
          const sentEarlier = sent
          return callRemoteOwnedServer(runtime, link, {
            method: 'orchestration.workerStart',
            params: { ...baseParams, model, effort },
            timeoutMs,
            requestId: forward.key,
            whileLink: ['open'],
            beforeSend: () => {
              claimSend()
              sent = true
            }
          }).catch((error: unknown) => {
            if (requestNeverLeft(error)) {
              sent = sentEarlier
            }
            throw error
          })
        })
    })
    receipt = called.result
    retryWarning = called.droppedWarning ?? retryWarning
  } catch (error) {
    const neverSent = settleUnansweredStart(
      runtime,
      link.conversation_id,
      taskId,
      forward.key,
      // A server that was off keeps its reservation, so the same request can be sent again.
      !sent && !failedBeforeSending(error)
        ? new OrchestrationError('invalid_argument', String(error), { effectsApplied: false })
        : error,
      nothingSent,
      sendAttempt
    )
    if (
      !sent ||
      (errorData(error)?.effectsApplied === false &&
        typeof errorData(error)?.dispatchId !== 'string' &&
        !(error instanceof OrchestrationError && error.code === 'operation_unknown'))
    ) {
      await cleanup?.().catch((cleanupError: unknown) => {
        console.warn('[bots] refused remote start budget cleanup will retry', cleanupError)
      })
    }
    throw nameRefusingComputer(
      inServerTerms(error, { server: server.name, forward, neverSent }),
      server.name
    )
  }
  const started = StartedOnServer.safeParse(receipt)
  if (started.success) {
    // The server's receipt names the agent in its launch, as a local start's does.
    const agent = started.data.agent ?? workerLaunchAgent(started.data.launch)
    const recorded = recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: started.data.dispatchId,
      requestKey: forward.key,
      peerRunId: started.data.run?.id,
      answeredTaskId: started.data.taskId,
      agent,
      worktreeId: answeredWorktreeId(receipt),
      ...failedStartOutcome(receipt)
    })
    if (!recorded) {
      // A reset already removed the reservation; a re-made pairing keeps it, so a later start of the Task there is refused here.
      throw new OrchestrationError(
        'run_not_found',
        `Run ${run.id} was reset, or its pairing with ${server.name} re-made, while this start was waiting, so this Orca records nothing for the worker it started there (Dispatch ${started.data.dispatchId}).`,
        { server: server.name }
      )
    }
    startCard({
      // As local and attached starts do: a start the server could not ready leaves no card.
      ready: started.data.state === 'ready',
      dispatchId: started.data.dispatchId,
      taskId: task.id,
      workerAddress: `dispatch:${started.data.dispatchId}`,
      task: task.spec
    })
  }
  const answer = withRemoteStartWarning(
    inServerTerms(receipt, { server: server.name, forward }),
    retryWarning
  )
  const placed = withRun(
    answer && typeof answer === 'object'
      ? {
          ...answer,
          // This Orca's Run and Task; the server's own Run for them is named apart.
          taskId,
          runId: run.id,
          runCreated: bindRun().created,
          keepOpenByDefault,
          ...(started.data?.run ? { serverRunId: started.data.run.id } : {})
        }
      : answer
  )
  return withCodeWorkTip(withQuestionLeftHere(attemptHere, params.forQuestion, placed))
}

/** What a start's failure says about its reservation: adopt the Dispatch it names, keep it for the server's queue to answer, or free it.
 *  Returns whether it is now recorded as never sent. */
function settleUnansweredStart(
  runtime: OrcaRuntimeService,
  conversationId: string,
  taskId: string,
  key: string,
  error: unknown,
  nothingSent: boolean,
  sendAttempt: number
): boolean {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const data = errorData(error)
  const named = typeof data?.dispatchId === 'string' ? data.dispatchId : undefined
  const outcomeUnknown =
    (error instanceof OrchestrationError && error.code === 'operation_unknown') ||
    (serverNeverAnswered(error) && data?.effectsApplied !== false)
  if (named) {
    recordRemoteStart(db, { conversationId, taskId, dispatchId: named, requestKey: key })
  } else if (!outcomeUnknown) {
    releaseRemotePlacement(
      db,
      { taskId, requestKey: key, conversationId, sendAttempt },
      // Any send of the request may be the one refused last; the ID says whether the request made the Task.
      { createdByStart: taskId === adoptedTaskId(key) }
    )
  } else if (nothingSent && failedBeforeSending(error)) {
    return markRemotePlacementNeverSent(db, taskId, key, sendAttempt)
  }
  return false
}
