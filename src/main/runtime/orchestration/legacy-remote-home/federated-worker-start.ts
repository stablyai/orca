import { federatedStartProtocol, federatedWorkerWorkspaceFields } from './federated-start-protocol'
import * as budget from '../../bot-budget-worker-launch'
import { recordBotBudgetUnstartedWork } from '../../bot-budget-unstarted-work'
import type { FederatedWorkerStartRequest } from './federated-worker-start-request'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import * as capabilities from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { orchestrationMigrationData } from '../../../../shared/orchestration/orchestration-rpc-contract'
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
import * as receipts from './federated-worker-start-receipts'
import { releaseRetriedWorkerTerminal } from '../../rpc/methods/orchestration/worker/release/retried-worker-terminal-release'
import { withWorkerStartNext } from '../../rpc/methods/orchestration/receipt-next'
import { recordReadyFederatedDispatch } from './federated-worker-ready-record'
import { federatedAttachParent, resolveFederatedChildParent } from './federated-worker-child-parent'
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
  if (!status.capabilities?.includes(capabilities.ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'orchestration_migration_required',
      `Connected server ${server.name} does not support the current orchestration contract. No effects were applied.`,
      orchestrationMigrationData('runtime_capability_missing')
    )
  }
  if (!status.capabilities?.includes(capabilities.ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${server.name} does not support orchestration federation.`
    )
  }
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
    capabilities.ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY
  )
  const federationProtocolVersion = federatedStartProtocol(status, supportsControlMail)

  const setupDecision = createsWorktree ? (params.setup ?? 'inherit') : 'not_applicable'
  const creationSetupSource = params.setup ? 'explicit_request' : 'orchestration_default'
  const budgetBotIds = await budget.admitBotBudgetFederatedLaunch(args)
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
  let sent = false
  let cleanup: (() => Promise<void>) | undefined
  try {
    cleanup = await recordBotBudgetUnstartedWork(
      runtime,
      budgetBotIds,
      `dispatch:${started.dispatch.id}`,
      { now: Date.now() }
    )
    await budget.admitBotBudgetFederatedLaunch(args)
    const called = await callRemoteStartWithRetryLaunchFallback({
      ...launchPlan,
      inherited: params.inheritedLaunchPreferences,
      retryWorktree: { ...params, effectsApplied: true },
      onFallback: (dropped) => {
        launch = dropped.requestedLaunch
        warning = joinWorkerStartWarnings(dropped.warning, childWarning)
      },
      send: ({ model, effort }) => {
        sent = true
        return runtime.callOrchestrationWorkerServer(
          server.environmentId,
          'orchestration.federationAttachStart',
          {
            runId,
            dispatchId: started.dispatch.id,
            taskId: taskForRemote.id,
            taskSpec: taskForRemote.spec,
            // Carry home dispatch depth so remote workers cannot re-enter as roots when nesting.
            depth: started.dispatch.depth,
            protocolVersion: federationProtocolVersion,
            // A server creates new-child as top-level plus this parent, so older servers parse it too.
            worktree: createsWorktree ? 'new-top-level' : worktree,
            ...federatedAttachParent(childParent),
            ...federatedWorkerWorkspaceFields(params, createsWorktree, creationSetupSource),
            model,
            effort,
            timeoutMs: budgets.readinessTimeoutMs,
            devMode: params.devMode
          },
          budgets.attachDeadlineMs,
          { orchestrationRequestId: orchestrationMutation.requestId },
          { contractVerified: true, ...pairingFence }
        )
      }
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
      const readyWorker = db.markWorkerDispatchReady(started.dispatch.id)
      runtime.ensureOrchestrationFederationRelay(runId)
      const reportsTurnStops = status.capabilities?.includes(
        capabilities.ORCHESTRATION_WORKER_TURN_STOP_REPORTS_RUNTIME_CAPABILITY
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
                ? runtime.getTerminalOrchestrationCliTarget(params.from).cliCommand
                : 'orca'
            }
      )
    } else if (remote.state === 'outcome_unknown') {
      const worker = db.markWorkerStartUnknown(
        started.dispatch.id,
        remote.failedStage ?? 'remote_attach',
        remote.lastError ?? 'The worker server reported an unknown start outcome.'
      )
      recordStarted(false)
      return receipts.federatedUnknownReceipt(
        worker,
        taskForRemote.id,
        server.name,
        launch,
        warning
      )
    } else {
      const worker = db.failWorkerStart(
        started.dispatch.id,
        remote.failedStage ?? 'remote_attach',
        receipts.federatedFailedStartReason(params, remote)
      )
      reportFailedWorkerStart(db, worker, notifyArrival)
      return receipts.federatedFailedReceipt(worker, { runId, taskId: taskForRemote.id }, server, {
        setup: remote.setup,
        launch,
        effects: remote.effects,
        residualResources: remote.residualResources,
        warning
      })
    }
  } catch (error) {
    if (!sent) {
      await cleanup?.()
    }
    const reason = error instanceof Error ? error.message : String(error)
    if (
      !sent ||
      (error instanceof OrchestrationError && receipts.isKnownRemoteStartFailure(error.code))
    ) {
      const worker = db.failWorkerStart(started.dispatch.id, 'remote_attach', reason)
      reportFailedWorkerStart(db, worker, notifyArrival)
      return receipts.federatedFailedReceipt(worker, { runId, taskId: taskForRemote.id }, server, {
        launch,
        warning
      })
    }
    const worker = db.markWorkerStartUnknown(started.dispatch.id, 'remote_attach', reason)
    recordStarted(false)
    return receipts.federatedUnknownReceipt(worker, taskForRemote.id, server.name, launch, warning)
  }
  recordStarted(true)
  return readyResult
}
