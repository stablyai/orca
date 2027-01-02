import { coordinatorKeepOpenByDefault } from '../../../rpc/methods/orchestration/worker/start/worker-keep-open-default'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import { createHash, randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  ORCHESTRATION_CHAT_LINEAGE_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_EFFORT_RANGE_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { startsInChatLineage } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { prepareCodeWorkTip } from '../../../rpc/methods/orchestration/worker/start/worker-code-work-tip'
import { prepareWorkerStart } from '../../../rpc/methods/orchestration/worker/worker-start-method'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'
import {
  callRemoteStartWithRetryLaunchFallback,
  prepareRemoteOwnedRetryLaunch,
  withRemoteStartWarning
} from '../../../rpc/methods/orchestration/worker/start/worker-retry-launch-defaults'
import {
  droppedEffortRangeWarning,
  withEffortForOlderServer,
  workerStartEffortRange
} from '../../../rpc/methods/orchestration/worker/start/launch/worker-effort-range'
import { joinWorkerStartWarnings } from '../../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import { resolveFederatedWorkerStartBudgets } from '../../../rpc/methods/orchestration/worker/start/launch/worker-start-budgets'
import { OrchestrationError } from '../../orchestration-error'
import { nameRefusingComputer } from '../../../rpc/methods/orchestration/worker/start/launch/worker-agent-host-preflight'
import { prepareWorkerStartCard } from '../../workers/launch/worker-start-card'
import { workerLaunchAgent } from '../../workers/launch/worker-launch-observation'
import type { OrchestrationWorkerServer } from '../environment-transport'
import {
  recordRemoteStart,
  releaseRemotePlacement,
  reserveRemotePlacement
} from '../../db/remote-owned/remote-placements'
import {
  markRemotePlacementNeverSent,
  refuseTaskOfClosedPairing
} from '../../db/remote-owned/remote-placement-hold'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { attemptHereRetriedOnServer, withQuestionLeftHere } from './remote-owned-local-retry'
import { serverSupports } from './remote-owned-capabilities'
import { callRemoteOwnedServer } from './remote-owned-calls'
import { resendLostStart } from './resend-lost-start'
import { trackRemoteStartSend } from './remote-starts-being-sent'
import { resolveRemoteOwnedWorktreeLinkage } from '../cross-machine-child-parent'
import { remoteForwardKey } from './remote-forward-caller'
import { resolveDispatchCreator } from '../../../rpc/methods/orchestration/runs/dispatch-creator'
import {
  answeredWorktreeId,
  errorData,
  failedBeforeSending,
  failedStartOutcome,
  inServerTerms,
  serverNeverAnswered,
  StartedOnServer
} from './remote-owned-answers'
import type { OrchestrationDb } from '../../db/orchestration-db'

type StartParams = z.infer<typeof WorkerStartParams>
type StartContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
>

/** Whether the server runs the workers placed on it as its own; with an older one, this Orca keeps them as remote attachments. */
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

/** The caller's options a server's start takes; this Orca's own fields, and a lineage or effort range
 *  the caller claimed itself, stay here. */
export function serverStartOptions(params: WorkerStartInput) {
  const {
    from: _from,
    run: _run,
    on: _on,
    task: _task,
    deps: _deps,
    parent: _parent,
    chatLineage: _chatLineage,
    agentEffortRange: _agentEffortRange,
    withoutGitHub: _withoutGitHub,
    inheritedLaunchPreferences: _inheritedLaunchPreferences,
    inheritedWorktree: _inheritedWorktree,
    inheritedCustomAcpAgent: _inheritedCustomAcpAgent,
    ...options
  } = params
  return options
}

/** One ID for the Task here and the start there, from the start's retry key, so a retry finds both. */
function adoptedTaskId(key: string): string {
  return `task_${createHash('sha256').update(`task\n${key}`).digest('hex').slice(0, 12)}`
}

/** Reserve the Task locally before launching on the server, then record the attempt on reply. */
export async function startRemoteOwnedWorker(
  runtime: OrcaRuntimeService,
  startParams: StartParams,
  ctx: StartContext,
  callerRequestId: string | undefined,
  gitHub: { withoutGitHub?: true } = {}
): Promise<unknown> {
  if (startParams.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--on starts a fresh worker and cannot reuse a session; omit --terminal to start one with the Task and its brief. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const attemptHere = attemptHereRetriedOnServer(db, startParams.retryOf)
  const { params, coordinator, bindRun, helperCreator, taskDeps, existingTask, withRun } =
    await prepareWorkerStart(startParams, ctx)
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.on!)
  // Sent with an owner's effort too: the server applies it if that effort is dropped.
  const unowned = { ...params, ownerEffort: undefined }
  const range = workerStartEffortRange(runtime, unowned, ctx.orchestrationCaller)
  const takesRange =
    range !== undefined &&
    (await serverSupports(runtime, server, ORCHESTRATION_WORKER_EFFORT_RANGE_RUNTIME_CAPABILITY))
  const ranged = takesRange
    ? { params, warning: undefined }
    : withEffortForOlderServer(runtime, params, ctx.orchestrationCaller, server.name, true)
  // A server that takes the range fits an effort without a model itself.
  const launch =
    takesRange && !params.model
      ? { params, warning: undefined }
      : await prepareRemoteOwnedRetryLaunch(ranged.params, server.name, () =>
          serverSupports(
            runtime,
            server,
            ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
          )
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
  const { task, nothingSent, sendAttempt } = reserveRemotePlacement(db, {
    link,
    taskId,
    requestKey: forward.key,
    retryOf: params.retryOf,
    retriesAttemptHere: attemptHere !== undefined,
    creator: resolveDispatchCreator(runtime, params.from, ctx.orchestrationCaller),
    create: existingTask
      ? undefined
      : {
          spec: params.spec!,
          taskTitle: params.taskTitle,
          displayName: params.taskDisplayName,
          deps: taskDeps,
          parentId: params.parent,
          createdByTerminalHandle: coordinator?.terminalHandle ?? undefined,
          createdByPaneKey: coordinator?.paneKey ?? undefined,
          createdByRunGeneration: run.consumer_generation
        }
  })
  // Its queue has a reader from the start, so mail sent before the answer still comes home.
  runtime.parts.orchestration.ensureOrchestrationFederationRelay(run.id)
  const { retryOf: _retryOf, ownerEffort, ...options } = serverStartOptions(launch.params)
  // Read before the wait: the server cannot tell a bot's worker from a person's, and the
  // coordinator's own Dispatch may settle while the server starts this one.
  const keepOpenByDefault = coordinatorKeepOpenByDefault(
    db,
    params.worktree,
    {
      orcaSessionId: coordinator?.orcaSessionId ?? null,
      creatorDispatchId: helperCreator?.id ?? null
    },
    (sessionId) => botOfSession(runtime.parts.bots.records, sessionId) !== null
  )
  const baseParams = {
    ...options,
    // A retry names the server's existing Task, whose ordinary retry checks refuse a spec.
    ...(params.retryOf && !attemptHere
      ? { retryOf: params.retryOf, task: task.id }
      : {
          spec: task.spec,
          ...(task.task_title ? { taskTitle: task.task_title } : {}),
          ...(task.display_name ? { taskDisplayName: task.display_name } : {})
        }),
    adoptTaskId: task.id,
    ...remoteLinkage,
    ...lineage,
    ...(takesRange ? { agentEffortRange: range } : {}),
    ...gitHub
  }
  let retryWarning = launch.warning
  let receipt: unknown
  // Nothing awaits between the reservation and here, nor between the answer and its record below.
  const sendEnded = trackRemoteStartSend(db, forward.key)
  try {
    const called = await callRemoteStartWithRetryLaunchFallback({
      inherited: params.inheritedLaunchPreferences,
      retryWorktree: params,
      model: options.model,
      effort: options.effort,
      send: ({ model, effort }) =>
        resendLostStart(budgets.attachDeadlineMs, (timeoutMs) =>
          callRemoteOwnedServer(runtime, link, {
            method: 'orchestration.workerStart',
            // The start schema refuses the owner's mark without its effort.
            params: { ...baseParams, model, effort, ...(effort ? { ownerEffort } : {}) },
            timeoutMs,
            requestId: forward.key,
            whileLink: ['open']
          })
        )
    })
    receipt = called.result
    retryWarning = called.droppedWarning ?? retryWarning
  } catch (error) {
    const neverSent = settleUnansweredStart(
      runtime,
      link.conversation_id,
      taskId,
      forward.key,
      error,
      !existingTask,
      nothingSent,
      sendAttempt
    )
    throw nameRefusingComputer(
      inServerTerms(error, { server: server.name, forward, neverSent }),
      server.name
    )
  } finally {
    sendEnded()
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
    joinWorkerStartWarnings(
      retryWarning,
      // A retry warning means the model and effort were dropped, fitted or not.
      retryWarning && !takesRange ? droppedEffortRangeWarning(range, server.name) : ranged.warning
    )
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
  createdByStart: boolean,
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
    releaseRemotePlacement(db, taskId, key, { createdByStart })
  } else if (nothingSent && failedBeforeSending(error)) {
    return markRemotePlacementNeverSent(db, taskId, key, sendAttempt)
  }
  return false
}
