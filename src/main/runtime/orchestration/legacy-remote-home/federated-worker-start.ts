import {
  assertFederatedWorkerServerCapabilities,
  buildFederatedAttachStartParams,
  buildFederatedReadyReceiptPayload,
  buildFederatedStartOptions,
  type FederatedWorkerStartRequest
} from './federated-worker-start-request'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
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
import { isWorkerStartTimeoutWithinTimerLimit } from '../../../../shared/orchestration/orchestration-timing-budgets'
import {
  federatedFailedReceipt,
  federatedFailedStartReason,
  federatedUnknownReceipt,
  isKnownRemoteStartFailure
} from './federated-worker-start-receipts'
import { releaseRetriedWorkerTerminal } from '../../rpc/methods/orchestration/worker/release/retried-worker-terminal-release'
import { withWorkerStartNext } from '../../rpc/methods/orchestration/receipt-next'
import { recordReadyFederatedDispatch } from './federated-worker-ready-record'
import { resolveFederatedChildParent } from './federated-worker-child-parent'
import { reportFailedWorkerStart } from '../workers/turn-stops/failed-worker-start-report'
import { dispatchWorkerStarted, prepareWorkerStartCard } from '../workers/launch/worker-start-card'
import {
  recordWorkerLaunchObservation,
  workerLaunchAgent
} from '../workers/launch/worker-launch-observation'

export async function startFederatedWorker(args: FederatedWorkerStartRequest): Promise<unknown> {
  const { params, runtime, db, task, orchestrationMutation } = args
  const recordStart = prepareWorkerStartCard(runtime, args.callerSession)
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
  const server = await runtime.resolveOrchestrationWorkerServer(params.on as string)
  const pairingFence = { expectedEnvironmentPairingRevision: server.pairingRevision }
  const budgets = resolveFederatedWorkerStartBudgets(params.timeoutMs)
  const status = (await runtime.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    budgets.preflightTimeoutMs,
    undefined,
    pairingFence
  )) as RuntimeStatus
  assertFederatedWorkerServerCapabilities(server.name, status.capabilities, params.readonly)
  const launchPlan = resolveFederatedWorkerLaunchPreferences({
    params,
    createsWorktree,
    capabilities: status.capabilities,
    serverName: server.name
  })
  const { requestedLaunch } = launchPlan
  const childParent = createMode
    ? await resolveFederatedChildParent({
        runtime,
        worktree: createMode,
        from: params.from,
        callerSession: args.callerSession,
        serverCapabilities: status.capabilities,
        serverName: server.name
      })
    : undefined
  const supportsControlMail = status.capabilities?.includes(
    ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY
  )
  const federationProtocolVersion =
    supportsControlMail &&
    status.capabilities?.includes(ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY)
      ? ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
      : supportsControlMail
        ? ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION
        : 1

  const setupDecision = createsWorktree ? (params.setup ?? 'inherit') : 'not_applicable'
  const creationSetupSource = params.setup ? 'explicit_request' : 'orchestration_default'
  const runId = args.bindRunId()
  const started = db.createStartingWorkerDispatch({
    creator: startingDispatchCreator(runtime, params.from, args.callerSession, args.callerScope),
    maxDepth: runtime.getNestedWorkerMaxDepth(),
    taskId: task?.id,
    taskSpec: params.spec,
    taskTitle: params.taskTitle,
    taskDeps: args.taskDeps,
    taskParentId: params.parent,
    taskRunId: runId,
    retryOf: params.retryOf,
    startOptions: buildFederatedStartOptions({
      server,
      worktree,
      params,
      requestedLaunch,
      readinessTimeoutMs: budgets.readinessTimeoutMs,
      createsWorktree,
      setupDecision,
      creationSetupSource
    }),
    runtimeEpoch: runtime.getRuntimeId(),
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

  db.recordWorkerStage({ dispatchId: started.dispatch.id, stage: 'remote_attach_requested' })
  const notifyArrival = (h: string, t: string) => runtime.notifyMessageArrived(h, t)
  const childWarning = childParent && 'warning' in childParent ? childParent.warning : undefined
  let warning = joinWorkerStartWarnings(launchPlan.warning, childWarning)
  let readyResult: unknown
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
        runtime.callOrchestrationWorkerServer(
          server.environmentId,
          'orchestration.federationAttachStart',
          buildFederatedAttachStartParams({
            runId,
            dispatchId: started.dispatch.id,
            taskId: taskForRemote.id,
            taskSpec: taskForRemote.spec,
            depth: started.dispatch.depth,
            protocolVersion: federationProtocolVersion,
            createsWorktree,
            worktree,
            childParent,
            creationSetupSource,
            params,
            model,
            effort,
            readinessTimeoutMs: budgets.readinessTimeoutMs
          }),
          budgets.attachDeadlineMs,
          { orchestrationRequestId: orchestrationMutation.requestId },
          { ...(params.readonly ? {} : { contractVerified: true }), ...pairingFence }
        )
    })
    const remote = parseRemoteFederatedWorkerStartReceipt(called.result)
    if (remote.dispatchId !== started.dispatch.id) {
      throw new OrchestrationError(
        'resource_server_mismatch',
        'The worker server returned a different Dispatch attachment.'
      )
    }
    recordWorkerLaunchObservation(db, started.dispatch.id, remote.launch)
    launch = resolveFederatedWorkerLaunchReceipt(
      remote.launch,
      called.requestedLaunch,
      remote.state === 'ready'
    )
    if (isReadyRemoteFederatedWorkerStartReceipt(remote)) {
      recordReadyFederatedDispatch(db, started.dispatch.id, remote)
      const readyWorker = db.markWorkerDispatchReady(started.dispatch.id)
      runtime.ensureOrchestrationFederationRelay(runId)
      const turnStopFallback = status.capabilities?.includes(
        ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY
      )
        ? undefined
        : {
            name: server.name,
            dispatchId: started.dispatch.id,
            cli: params.from
              ? runtime.getTerminalOrchestrationCliTarget(params.from).cliCommand
              : 'orca'
          }
      readyResult = withWorkerStartNext(
        buildFederatedReadyReceiptPayload({
          runId,
          taskId: taskForRemote.id,
          dispatchId: started.dispatch.id,
          stage: readyWorker.stage,
          server,
          setup: remote.setup,
          launch,
          readonly: remote.readonly,
          timeoutMs: budgets.readinessTimeoutMs,
          effects: remote.effects,
          residualResources: remote.residualResources,
          warning: joinWorkerStartWarnings(warning, remote.warning)
        }),
        turnStopFallback
      )
    } else if (remote.state === 'outcome_unknown') {
      const worker = db.markWorkerStartUnknown(
        started.dispatch.id,
        remote.failedStage ?? 'remote_attach',
        remote.lastError ?? 'The worker server reported an unknown start outcome.'
      )
      recordStarted(false)
      return federatedUnknownReceipt(
        worker,
        taskForRemote.id,
        server.name,
        launch,
        joinWorkerStartWarnings(warning, remote.warning),
        remote.readonly
      )
    } else {
      const worker = db.failWorkerStart(
        started.dispatch.id,
        remote.failedStage ?? 'remote_attach',
        federatedFailedStartReason(params, remote)
      )
      reportFailedWorkerStart(db, worker, notifyArrival)
      return federatedFailedReceipt(worker, { runId, taskId: taskForRemote.id }, server, {
        setup: remote.setup,
        launch,
        readonly: remote.readonly,
        effects: remote.effects,
        residualResources: remote.residualResources,
        warning: joinWorkerStartWarnings(warning, remote.warning)
      })
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (error instanceof OrchestrationError && isKnownRemoteStartFailure(error.code)) {
      const worker = db.failWorkerStart(started.dispatch.id, 'remote_attach', reason)
      reportFailedWorkerStart(db, worker, notifyArrival)
      return federatedFailedReceipt(worker, { runId, taskId: taskForRemote.id }, server, {
        launch,
        warning
      })
    }
    const worker = db.markWorkerStartUnknown(started.dispatch.id, 'remote_attach', reason)
    recordStarted(false)
    return federatedUnknownReceipt(worker, taskForRemote.id, server.name, launch, warning)
  }
  recordStarted(true)
  return readyResult
}
