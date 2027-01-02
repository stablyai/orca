import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import {
  workerFederationProtocol,
  type FederatedWorkerStartRequest
} from './federated-worker-start-request'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { orchestrationMigrationData } from '#shared/orchestration/orchestration-rpc-contract'
import { OrchestrationError } from '../orchestration-error'
import {
  assertWorkerLaunchPreferencesCreateTerminal,
  joinWorkerStartWarnings,
  resolveFederatedWorkerLaunchPreferences,
  resolveFederatedWorkerLaunchReceipt
} from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import { callRemoteStartWithRetryLaunchFallback } from '../../rpc/methods/orchestration/worker/start/worker-retry-launch-defaults'
import { validateFederatedWorkerStartPlacement } from '../../rpc/methods/orchestration/worker/start/launch/worker-start-validation'
import { resolveFederatedWorkerStartBudgets } from '../../rpc/methods/orchestration/worker/start/launch/worker-start-budgets'
import { startingDispatchCreator } from '../../rpc/methods/orchestration/runs/dispatch-creator'
import {
  isReadyRemoteFederatedWorkerStartReceipt,
  parseRemoteFederatedWorkerStartReceipt
} from './federated-attach-receipt'
import { isWorkerStartTimeoutWithinTimerLimit } from '#shared/orchestration/orchestration-timing-budgets'
import { errorMessage } from '#shared/errors/error-message'
import {
  federatedFailedReceipt,
  federatedFailedStartReason,
  federatedUnknownReceipt,
  isKnownRemoteStartFailure
} from './federated-worker-start-receipts'
import { releaseRetriedWorkerTerminal } from '../../rpc/methods/orchestration/worker/release/retried-worker-terminal-release'
import { withWorkerStartNext } from '../../rpc/methods/orchestration/receipt-next'
import { recordReadyFederatedDispatch } from './federated-worker-ready-record'
import { federatedAttachParent, resolveFederatedChildParent } from './federated-worker-child-parent'
import { reportFailedWorkerStart } from '../workers/turn-stops/failed-worker-start-report'
import { agentOrcaCli } from '../workers/launch/orchestration-cli-command'
import { dispatchWorkerStarted, prepareWorkerStartCard } from '../workers/launch/worker-start-card'
import {
  recordWorkerLaunchObservation,
  workerLaunchAgent
} from '../workers/launch/worker-launch-observation'

function assertLegacyFederationCarriesRole(
  db: FederatedWorkerStartRequest['db'],
  serverName: string,
  params: FederatedWorkerStartRequest['params'],
  task: FederatedWorkerStartRequest['task']
): void {
  const existingRole = task ? (db.tasks.getTask(task.id)?.kind ?? null) : null
  if (params.kind === undefined && (existingRole === null || existingRole === 'worker')) {
    return
  }
  // Legacy federation has no host Task or role projection, so a role it records here couldn't reach the server.
  const instruction =
    existingRole !== null && existingRole !== 'worker'
      ? `This Task is already marked ${existingRole}. Start locally or use a remote-owned server that supports worker roles. No effects were applied.`
      : 'Start without --kind. No effects were applied.'
  throw new OrchestrationError(
    'capability_unsupported',
    `Connected server ${serverName} uses legacy federation, which cannot carry worker roles. ${instruction}`,
    { effectsApplied: false }
  )
}

export async function startFederatedWorker(
  args: FederatedWorkerStartRequest
): Promise<WorkerStartReceipt> {
  const { params, runtime, db, task, orchestrationMutation } = args
  const { workerDispatches } = db
  const recordStart = await prepareWorkerStartCard(runtime, args.callerSession)
  if (!isWorkerStartTimeoutWithinTimerLimit(params.timeoutMs)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--timeout-ms is too large for worker-start transport grace; the derived timeout must fit within the timer limit.'
    )
  }
  if (!orchestrationMutation) {
    throw new OrchestrationError(
      'invalid_argument',
      'Remote worker-start requires a durable retry request.'
    )
  }
  const worktree = params.worktree ?? 'current'
  if (worktree === 'current') {
    throw new OrchestrationError(
      'invalid_argument',
      '--on requires an exact remote worktree selector, new-child or new-top-level.'
    )
  }
  const createMode = worktree === 'new-top-level' || worktree === 'new-child' ? worktree : undefined
  const createsWorktree = createMode !== undefined
  assertWorkerLaunchPreferencesCreateTerminal(params)
  validateFederatedWorkerStartPlacement(params, createsWorktree)
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(
    params.on as string
  )
  const pairingFence = { expectedEnvironmentPairingRevision: server.pairingRevision }
  const budgets = resolveFederatedWorkerStartBudgets(params.timeoutMs)
  const status = await runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    budgets.preflightTimeoutMs,
    undefined,
    pairingFence
  )
  if (!status.capabilities?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'orchestration_migration_required',
      `Connected server ${server.name} does not support the current orchestration contract. No effects were applied.`,
      orchestrationMigrationData('runtime_capability_missing')
    )
  }
  if (!status.capabilities?.includes(ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${server.name} does not support orchestration federation.`
    )
  }
  assertLegacyFederationCarriesRole(db, server.name, params, task)
  const launchPlan = resolveFederatedWorkerLaunchPreferences({
    params,
    createsWorktree,
    // Legacy federated worker-start runs terminals only, so reject Chat-only overrides before creating a Dispatch.
    surface: 'terminal',
    capabilities: status.capabilities,
    serverName: server.name
  })
  const { requestedLaunch } = launchPlan
  const childParent = createMode
    ? await resolveFederatedChildParent({
        runtime,
        projects: runtime.parts.projects,
        worktree: createMode,
        from: params.from,
        callerSession: args.callerSession,
        serverCapabilities: status.capabilities,
        serverName: server.name
      })
    : undefined
  const federationProtocolVersion = workerFederationProtocol(status.capabilities)
  const setupDecision = createsWorktree ? (params.setup ?? 'inherit') : 'not_applicable'
  const creationSetupSource = params.setup ? 'explicit_request' : 'orchestration_default'
  const runId = args.bindRunId()
  const started = db.workerStarts.createStartingWorkerDispatch({
    creator: startingDispatchCreator(
      runtime,
      params.from,
      args.callerSession,
      args.callerScope,
      args.startedFor
    ),
    maxDepth: runtime.parts.orchestration.getNestedWorkerMaxDepth(),
    taskId: task?.id,
    taskSpec: params.spec,
    taskTitle: params.taskTitle,
    taskDisplayName: params.taskDisplayName,
    taskKind: params.kind,
    taskDeps: args.taskDeps,
    taskParentId: params.parent,
    taskRunId: runId,
    retryOf: params.retryOf,
    handoffMessageId: args.handoffMessageId,
    startOptions: {
      on: server.environmentId,
      serverName: server.name,
      worktree,
      name: params.name ?? null,
      repo: params.repo ?? null,
      baseBranch: params.baseBranch ?? null,
      terminal: params.terminal ?? null,
      agent: params.agent ?? null,
      launch: requestedLaunch,
      timeoutMs: budgets.readinessTimeoutMs,
      setup: setupDecision,
      setupSource: createsWorktree ? creationSetupSource : 'existing_worktree'
    },
    runtimeEpoch: runtime.parts.host.getRuntimeId(),
    mutationReceipt: orchestrationMutation,
    federation: {
      environmentId: server.environmentId,
      environmentName: server.name,
      peerFingerprint: server.peerFingerprint,
      protocolVersion: federationProtocolVersion
    }
  })
  // A remote retry can replace a failed local attempt whose terminal is still live here.
  releaseRetriedWorkerTerminal(runtime, db, { retryOf: params.retryOf })
  const createdTask = started.task
  const taskForRemote = task ?? createdTask
  // An unknown outcome may yet be a running worker: a bot records it, with no card.
  const recordStarted = (ready: boolean) => {
    const agent = workerLaunchAgent(launch) ?? workerLaunchAgent(requestedLaunch)
    if (!params.terminal) {
      recordStart(dispatchWorkerStarted(ready, started.dispatch.id, taskForRemote, agent))
    }
  }

  db.workerStages.recordWorkerStage({
    dispatchId: started.dispatch.id,
    stage: 'remote_attach_requested'
  })
  const notifyArrival = (h: string, t: string) => runtime.parts.mail.notifyMessageArrived(h, t)
  const childWarning = childParent && 'warning' in childParent ? childParent.warning : undefined
  let warning = joinWorkerStartWarnings(launchPlan.warning, childWarning)
  let readyResult: WorkerStartReceipt
  let launch = requestedLaunch
  try {
    const called = await callRemoteStartWithRetryLaunchFallback({
      ...launchPlan,
      inherited: params.inheritedLaunchPreferences,
      retryWorktree: { ...params, effectsApplied: true },
      onFallback: (dropped) => {
        launch = dropped.requestedLaunch
        warning = joinWorkerStartWarnings(dropped.warning, childWarning)
      },
      send: ({ model, effort }) =>
        runtime.parts.orchestration.callOrchestrationWorkerServer(
          server.environmentId,
          'orchestration.federationAttachStart',
          {
            runId,
            dispatchId: started.dispatch.id,
            taskId: taskForRemote.id,
            taskSpec: taskForRemote.spec,
            ...(createdTask.display_name ? { taskDisplayName: createdTask.display_name } : {}),
            // Carry home dispatch depth so remote workers cannot re-enter as roots when nesting.
            depth: started.dispatch.depth,
            protocolVersion: federationProtocolVersion,
            // A server creates new-child as top-level plus this parent, so older servers parse it too.
            worktree: createsWorktree ? 'new-top-level' : worktree,
            ...federatedAttachParent(childParent),
            name: params.name,
            repo: params.repo,
            baseBranch: params.baseBranch,
            displayName: params.displayName,
            ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
            comment: params.comment,
            setup: createsWorktree ? params.setup : undefined,
            setupSource: createsWorktree ? creationSetupSource : undefined,
            terminal: params.terminal,
            agent: params.agent,
            model,
            effort,
            timeoutMs: budgets.readinessTimeoutMs,
            devMode: params.devMode
          },
          budgets.attachDeadlineMs,
          { orchestrationRequestId: orchestrationMutation.requestId },
          { contractVerified: true, ...pairingFence }
        )
    })
    const remote = parseRemoteFederatedWorkerStartReceipt(called.result)
    if (remote.dispatchId !== started.dispatch.id) {
      throw new OrchestrationError(
        'resource_server_mismatch',
        'The worker server returned a different Dispatch attachment.'
      )
    }
    warning = joinWorkerStartWarnings(warning, remote.warning)
    recordWorkerLaunchObservation(db, started.dispatch.id, remote.launch)
    launch = resolveFederatedWorkerLaunchReceipt(
      remote.launch,
      called.requestedLaunch,
      remote.state === 'ready'
    )
    if (isReadyRemoteFederatedWorkerStartReceipt(remote)) {
      recordReadyFederatedDispatch(db, started.dispatch.id, remote)
      const readyWorker = workerDispatches.markWorkerDispatchReady(started.dispatch.id)
      runtime.parts.orchestration.ensureOrchestrationFederationRelay(runId)
      const reportsTurnStops = status.capabilities?.includes(
        ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY
      )
      readyResult = withWorkerStartNext(
        {
          runId,
          taskId: taskForRemote.id,
          dispatchId: started.dispatch.id,
          state: 'ready',
          stage: readyWorker.stage,
          server: { environmentId: server.environmentId, name: server.name },
          setup: remote.setup,
          launch,
          timeoutMs: budgets.readinessTimeoutMs,
          effects: remote.effects ?? [],
          residualResources: remote.residualResources ?? [],
          ...(warning ? { warning } : {})
        },
        reportsTurnStops
          ? undefined
          : {
              name: server.name,
              dispatchId: started.dispatch.id,
              cli: params.from
                ? agentOrcaCli(
                    runtime.parts.orchestration.getTerminalOrchestrationCliTarget(params.from)
                  )
                : 'orca'
            }
      )
    } else if (remote.state === 'outcome_unknown') {
      const worker = workerDispatches.markWorkerStartUnknown(
        started.dispatch.id,
        remote.failedStage ?? 'remote_attach',
        remote.lastError ?? 'The worker server reported an unknown start outcome.'
      )
      recordStarted(false)
      return federatedUnknownReceipt(worker, taskForRemote.id, server.name, launch, warning)
    } else {
      const worker = workerDispatches.failWorkerStart(
        started.dispatch.id,
        remote.failedStage ?? 'remote_attach',
        federatedFailedStartReason(params, remote)
      )
      reportFailedWorkerStart(db, worker, notifyArrival)
      return federatedFailedReceipt(worker, { runId, taskId: taskForRemote.id }, server, {
        setup: remote.setup,
        launch,
        effects: remote.effects,
        residualResources: remote.residualResources,
        warning
      })
    }
  } catch (error) {
    const reason = errorMessage(error)
    if (error instanceof OrchestrationError && isKnownRemoteStartFailure(error.code)) {
      const worker = workerDispatches.failWorkerStart(started.dispatch.id, 'remote_attach', reason)
      reportFailedWorkerStart(db, worker, notifyArrival)
      return federatedFailedReceipt(worker, { runId, taskId: taskForRemote.id }, server, {
        launch,
        warning
      })
    }
    const { id } = started.dispatch
    const worker = workerDispatches.markWorkerStartUnknown(id, 'remote_attach', reason)
    recordStarted(false)
    return federatedUnknownReceipt(worker, taskForRemote.id, server.name, launch, warning)
  }
  recordStarted(true)
  return readyResult
}
