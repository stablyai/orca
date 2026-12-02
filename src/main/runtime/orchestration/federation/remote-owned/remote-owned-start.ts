import { coordinatorKeepOpenByDefault } from '../../../rpc/methods/orchestration/worker/start/worker-keep-open-default'
import { botOfSession } from '../../../../bots/bot-session-tabs'
import { createHash, randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { prepareWorkerStart } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'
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
import {
  recordRemoteStart,
  reserveRemotePlacement,
  settleUnansweredRemotePlacement
} from '../../db/remote-owned/remote-placements'
import { refuseTaskOfClosedPairing } from '../../db/remote-owned/remote-placement-hold'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { attemptHereRetriedOnServer, withQuestionLeftHere } from './remote-owned-local-retry'
import { forwardedChatLineage, serverSupports } from './remote-owned-start-preflight'
import { callRemoteOwnedServer } from './remote-owned-calls'
import { resolveCrossMachineChildParent } from '../cross-machine-child-parent'
import { remoteForwardKey } from './remote-forward-caller'
import { resolveDispatchCreator } from '../../../rpc/methods/orchestration/runs/dispatch-creator'
import {
  answeredWorktreeId,
  errorData,
  failedBeforeSending,
  inServerTerms,
  RemoteStartRequestReceipt,
  remoteStartOutcomeUnknown,
  StartedOnServer
} from './remote-owned-answers'

type StartParams = z.infer<typeof WorkerStartParams>
type StartContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
>

/** The caller's options a server's start takes; this Orca's own fields, and a lineage claim the
 *  caller made itself, stay here. */
export function serverStartOptions(params: WorkerStartInput) {
  const {
    from: _from,
    run: _run,
    on: _on,
    task: _task,
    deps: _deps,
    parent: _parent,
    chatLineage: _chatLineage,
    inheritedLaunchPreferences: _inheritedLaunchPreferences,
    ...options
  } = params
  return options
}

/** One ID for the Task here and the start there, from the start's retry key, so a retry finds both. */
function adoptedTaskId(key: string): string {
  return `task_${createHash('sha256').update(`task\n${key}`).digest('hex').slice(0, 12)}`
}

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
  if (startParams.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal names a terminal on this Orca, so it cannot be used with --on. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const db = runtime.getOrchestrationDb()
  const attemptHere = attemptHereRetriedOnServer(db, startParams.retryOf)
  const { params, coordinator, bindRun, helperCreator, taskDeps, existingTask, withRun } =
    await prepareWorkerStart(startParams, ctx)
  const server = await runtime.resolveOrchestrationWorkerServer(params.on!)
  const launch = await prepareRemoteOwnedRetryLaunch(params, server.name, () =>
    serverSupports(runtime, server, ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY)
  )
  // This caller's workspace is here, so a server's new-child nests under it across machines.
  const crossStoreParent =
    params.worktree === 'new-child'
      ? await resolveCrossMachineChildParent(runtime, params.from, ctx.orchestrationCaller)
      : undefined
  const lineage = await forwardedChatLineage(runtime, db, params, ctx.orchestrationCaller, server)
  const { run } = bindRun()
  // An older CLI sends no request ID; the start still runs, but a retry cannot find it.
  const forward = remoteForwardKey(runtime, ctx, params.from, callerRequestId ?? randomUUID())!
  const taskId = existingTask?.id ?? adoptedTaskId(forward.key)
  const budgets = resolveFederatedWorkerStartBudgets(params.timeoutMs)
  // Before any link is written: a Task an earlier pairing with this server placed is not reused there.
  refuseTaskOfClosedPairing(db, taskId, server)
  const link = openRemoteRunLink(db, run.id, server, (handle, type) =>
    runtime.notifyMessageArrived(handle, type)
  )
  const parentStart = crossStoreParent
    ? { instanceId: crossStoreParent.instanceId, attemptId: randomUUID() }
    : undefined
  const { task, nothingSent, sendAttempt } = reserveRemotePlacement(db, {
    link,
    taskId,
    requestKey: forward.key,
    parentStart,
    retryOf: params.retryOf,
    retriesAttemptHere: attemptHere !== undefined,
    creator: resolveDispatchCreator(runtime, params.from, ctx.orchestrationCaller),
    create: existingTask
      ? undefined
      : {
          spec: params.spec!,
          taskTitle: params.taskTitle,
          deps: taskDeps,
          parentId: params.parent,
          createdByTerminalHandle: coordinator?.terminalHandle ?? undefined,
          createdByPaneKey: coordinator?.paneKey ?? undefined,
          createdByRunGeneration: run.consumer_generation
        }
  })
  // Its queue has a reader from the start, so mail sent before the answer still comes home.
  runtime.ensureOrchestrationFederationRelay(run.id)
  const { retryOf: _retryOf, ...options } = serverStartOptions(launch.params)
  // Read before the wait: the server cannot tell a bot's worker from a person's, and the
  // coordinator's own Dispatch may settle while the server starts this one.
  const keepOpenByDefault = coordinatorKeepOpenByDefault(
    db,
    params.worktree,
    {
      orcaSessionId: coordinator?.orcaSessionId ?? null,
      creatorDispatchId: helperCreator?.id ?? null
    },
    (sessionId) => botOfSession(runtime.bots, sessionId) !== null
  )
  const startCard = prepareWorkerStartCard(runtime, ctx.orchestrationCaller)
  const baseParams = {
    ...options,
    // A retry names the server's existing Task, whose ordinary retry checks refuse a spec.
    ...(params.retryOf && !attemptHere
      ? { retryOf: params.retryOf, task: task.id }
      : { spec: task.spec, ...(task.task_title ? { taskTitle: task.task_title } : {}) }),
    adoptTaskId: task.id,
    ...(crossStoreParent ? { crossStoreParent } : {}),
    ...lineage
  }
  let retryWarning = launch.warning
  let receipt: unknown
  let missedReply: { error: unknown } | undefined
  try {
    const called = await callRemoteStartWithRetryLaunchFallback({
      inherited: params.inheritedLaunchPreferences,
      model: options.model,
      effort: options.effort,
      send: ({ model, effort }) =>
        callRemoteOwnedServer(runtime, link, {
          method: 'orchestration.workerStart',
          params: { ...baseParams, model, effort },
          timeoutMs: budgets.attachDeadlineMs,
          requestId: forward.key,
          whileLink: ['open']
        })
    })
    receipt = called.result
    retryWarning = called.droppedWarning ?? retryWarning
  } catch (error) {
    const refusal = nameRefusingComputer(
      inServerTerms(error, { server: server.name, forward }),
      server.name
    )
    // A no-answer receipt read can prove the placement without repeating the mutation.
    const recovered =
      crossStoreParent &&
      remoteStartOutcomeUnknown(error) &&
      !(nothingSent && failedBeforeSending(error))
        ? RemoteStartRequestReceipt.safeParse(
            await callRemoteOwnedServer(runtime, link, {
              method: 'orchestration.requestShow',
              receiptLookup: true,
              params: { request: forward.key },
              timeoutMs: ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
              whileLink: ['open']
            }).catch(() => undefined)
          )
        : undefined
    if (
      recovered?.success &&
      recovered.data.requestId === forward.key &&
      StartedOnServer.safeParse(recovered.data.receipt).success
    ) {
      receipt = recovered.data.receipt
      missedReply = { error: refusal }
    } else {
      settleUnansweredStart(
        runtime,
        link.conversation_id,
        taskId,
        forward.key,
        error,
        !existingTask,
        nothingSent,
        sendAttempt,
        parentStart?.attemptId
      )
      throw refusal
    }
  }
  const started = StartedOnServer.safeParse(receipt)
  if (started.success) {
    // The server's receipt names the agent in its launch, as a local start's does.
    const agent = started.data.agent ?? workerLaunchAgent(started.data.launch)
    const worktreeId = answeredWorktreeId(receipt)
    const recorded = recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: started.data.dispatchId,
      requestKey: forward.key,
      peerRunId: started.data.run?.id,
      agent,
      worktreeId,
      parentStart: parentStart && {
        attemptId: parentStart.attemptId,
        failedBeforePlacement:
          started.data.state === 'failed' &&
          started.data.effects?.length === 0 &&
          started.data.residualResources?.length === 0
      }
    })
    if (missedReply) {
      throw missedReply.error
    }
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
  return withQuestionLeftHere(attemptHere, params.forQuestion, placed)
}

/** What a start's failure says about its reservation: adopt the Dispatch it names, keep it for the server's queue to answer, or free it. */
function settleUnansweredStart(
  runtime: OrcaRuntimeService,
  conversationId: string,
  taskId: string,
  key: string,
  error: unknown,
  createdByStart: boolean,
  nothingSent: boolean,
  sendAttempt: number,
  parentAttemptId: string | undefined
): void {
  const db = runtime.getOrchestrationDb()
  const data = errorData(error)
  const named = typeof data?.dispatchId === 'string' ? data.dispatchId : undefined
  const parentStart = parentAttemptId ? { conversationId, attemptId: parentAttemptId } : undefined
  if (named) {
    recordRemoteStart(db, {
      conversationId,
      taskId,
      dispatchId: named,
      requestKey: key,
      parentStart
    })
    return
  }
  const outcomeUnknown = remoteStartOutcomeUnknown(error)
  const neverSent = outcomeUnknown && nothingSent && failedBeforeSending(error)
  if (!outcomeUnknown || neverSent) {
    settleUnansweredRemotePlacement(db, taskId, key, {
      createdByStart,
      neverSentAttempt: neverSent ? sendAttempt : undefined,
      unsentParentStart:
        nothingSent && (neverSent || data?.effectsApplied === false) ? parentStart : undefined
    })
  }
}
