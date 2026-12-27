import { TerminalWorkerModelWait } from '../../terminal/lifecycle/terminal-worker-model-wait'
import { WorkerStopInputQueue } from '../../terminal/stop/worker-stop-input-queue'
import { ActiveWorkspaceContextResolver } from '../../terminal/wait/active-workspace-context'
import { SetupTerminalCompletion } from '../../terminal/wait/setup-terminal-completion'
import { WorkerAutoReleaseActivity } from '../terminal-authority/release/worker-auto-release-activity'
import { WorkerTerminalProcessExitProof } from '../terminal-authority/release/worker-terminal-process-exit-proof'
import type { AgentWorkersDeps } from './agent-workers-contract'
import { createRuntimeTerminalWorkerApprovals } from './approvals/terminal-worker-approvals'
import { WorkerAgentLaunchers } from './launch/worker-agent-launchers'
import { AgentExitConfirmation } from './lifecycle/agent-exit-confirmation'
import { WorkerAgentExits } from './lifecycle/worker-agent-exits'
import { WorkerExitSettlement } from './lifecycle/worker-exit-settlement'
import { WorkerTerminalProviderSession } from './transcripts/worker-terminal-provider-session'
import { settleRestartCutStart } from './turn-stops/awaiting-worker-start-report'
import { ChatWorkerModelWait } from './turn-stops/chat-worker-model-wait'
import { RedirectedMailWaits } from './turn-stops/redirected-mail-waits'
import { TerminalWorkerTurnStops } from './turn-stops/terminal-worker-turn-stops'
import { UnconfirmedWorkerStartReporter } from './turn-stops/unconfirmed-worker-start-reporter'
import { coordinatorMailboxDeps } from './turn-stops/worker-coordinator-mailbox-deps'
import { hostWorkerTurnStopDeps } from './turn-stops/worker-turn-stop-host-deps'
import { createWorkerQuotaRecoveryRuntimeHook } from './turn-stops/worker-quota-pool-runtime'
import type { WorkerTurnStopReportDeps } from './turn-stops/worker-turn-stop-report'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { errorMessage } from '#shared/errors/error-message'
import type { LaunchSuccessorResult } from './turn-stops/worker-quota-pool-recovery'

function parseStartLocalWorkerReceipt(receipt: unknown): LaunchSuccessorResult {
  const obj = receipt && typeof receipt === 'object' ? receipt : null
  const dispatchId =
    obj && 'dispatchId' in obj && typeof obj.dispatchId === 'string'
      ? obj.dispatchId
      : obj &&
          'dispatch' in obj &&
          obj.dispatch &&
          typeof obj.dispatch === 'object' &&
          'id' in obj.dispatch &&
          typeof obj.dispatch.id === 'string'
        ? obj.dispatch.id
        : undefined
  const state = obj && 'state' in obj && typeof obj.state === 'string' ? obj.state : undefined
  const lastError =
    obj && 'lastError' in obj && typeof obj.lastError === 'string' ? obj.lastError : undefined
  if (state === 'outcome_unknown') {
    return {
      kind: 'outcome_unknown',
      ...(dispatchId ? { dispatchId } : {}),
      reason: lastError ?? 'Worker start outcome is unknown.'
    }
  }
  if (state === 'failed') {
    return {
      kind: 'failed',
      ...(dispatchId ? { dispatchId } : {}),
      reason: lastError ?? 'Worker start failed.'
    }
  }
  if (!dispatchId) {
    return { kind: 'failed', reason: 'Successor worker launch did not return a dispatch id.' }
  }
  return state === 'starting' ? { kind: 'starting', dispatchId } : { kind: 'ready', dispatchId }
}

/** The controllers behind `AgentWorkersPart`; all of them report through one set of report deps. */
export function createAgentWorkersControls(
  deps: AgentWorkersDeps,
  setupCompletionTokens: Map<string, string>
) {
  const reportDeps = createReportDeps(deps)
  const exits = new WorkerExitSettlement(deps, reportDeps)
  return {
    reportDeps,
    exits,
    agentExits: new WorkerAgentExits(deps, exits),
    exitConfirmation: new AgentExitConfirmation(deps),
    exitProof: new WorkerTerminalProcessExitProof({
      getOrchestrationDb: () => deps.orchestration.openedDb,
      getController: () => deps.ptyHost.ptyController
    }),
    launchers: createLaunchers(deps),
    providerSession: createProviderSession(deps),
    activeWorkspaceContext: new ActiveWorkspaceContextResolver({
      getStore: () => deps.host.store,
      resolveWorkspaceSelector: (selector, scope) =>
        deps.catalog.resolveWorkspaceSelector(selector, scope)
    }),
    setupTerminals: createSetupTerminals(deps, setupCompletionTokens),
    autoReleaseActivity: new WorkerAutoReleaseActivity(() => deps.orchestration.openedDb),
    stopInput: createStopInput(deps),
    unconfirmedStarts: createUnconfirmedStarts(deps, reportDeps),
    ...createModelWaits(deps, reportDeps),
    ...createTurnStops(deps, reportDeps)
  }
}

function createReportDeps({
  host,
  orchestration,
  input,
  mail,
  catalog
}: AgentWorkersDeps): WorkerTurnStopReportDeps {
  const recoverWorkerQuotaExhaustion = createWorkerQuotaRecoveryRuntimeHook({
    getDb: () => orchestration.openedDb,
    runtimeEpoch: host.runtimeId,
    getBots: () => host.store?.getBots() ?? [],
    getDisabledAgents: () => host.store?.getSettings().disabledTuiAgents,
    resolveWorktreeTarget: async (worktreeId) => {
      if (!worktreeId) {
        return { path: null }
      }
      try {
        const scope = await catalog.resolveTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
        return { path: scope.path ?? null, connectionId: scope.connectionId ?? null }
      } catch {
        return { path: null }
      }
    },
    notify: (...report) => mail.orchestrationMailboxNotifications.notifyWorkerReport(...report),
    launchSuccessor: async (request) => {
      const db = orchestration.getOrchestrationDb()
      const task = db.tasks.getTask(request.taskId)
      if (!task) {
        return { kind: 'failed', reason: `Task ${request.taskId} not found.` }
      }
      const priorDispatch = db.dispatches.getDispatchContextById(request.retryOfDispatchId)
      const run = db.runs.getRun(task.run_id)
      const [
        { startLocalWorker },
        { decideStartMode },
        { getStructuredAgentSessionHost },
        { formatOrcaSessionAddress, isOrcaSessionId },
        { OrchestrationError }
      ] = await Promise.all([
        import('../../rpc/methods/orchestration/worker/start/local-worker-start'),
        import('../../rpc/methods/orchestration/worker/start/worker-chat-lineage'),
        import('../../../native-chat/agent-session-wire/host/structured-agent-session-registry'),
        import('#shared/agent-session/identity/orca-session-address'),
        import('../orchestration-error')
      ])
      const creatorSessionId =
        priorDispatch?.creator_orca_session_id ?? run?.coordinator_orca_session_id ?? null
      const from =
        (creatorSessionId && isOrcaSessionId(creatorSessionId)
          ? formatOrcaSessionAddress(creatorSessionId)
          : undefined) ??
        priorDispatch?.creator_handle ??
        run?.coordinator_handle ??
        undefined
      if (!from) {
        return { kind: 'failed', reason: `Run ${task.run_id} has no creator handle for launch.` }
      }
      const sessionHost = getStructuredAgentSessionHost()
      const sessionRecord =
        creatorSessionId && isOrcaSessionId(creatorSessionId)
          ? sessionHost?.deps.store.getRecord(creatorSessionId)
          : null
      const verifiedCaller =
        creatorSessionId && isOrcaSessionId(creatorSessionId) && sessionRecord
          ? {
              address: formatOrcaSessionAddress(creatorSessionId),
              terminalHandle: null,
              paneKey: null,
              orcaSessionId: creatorSessionId,
              sessionId: creatorSessionId,
              workspaceId: sessionRecord.location.workspaceId
            }
          : undefined
      const helperCreator = priorDispatch?.creator_dispatch_id
        ? (db.dispatches.getDispatchContextById(priorDispatch.creator_dispatch_id) ?? undefined)
        : undefined
      const params = {
        task: request.taskId,
        retryOf: request.retryOfDispatchId,
        ...(request.worktreeId ? { worktree: `id:${request.worktreeId}` } : {}),
        agent: request.candidate.agent,
        ...(request.candidate.model ? { model: request.candidate.model } : {}),
        ...(request.candidate.effort ? { effort: request.candidate.effort } : {}),
        from
      }
      const { mode, chatLineage } = decideStartMode(
        host.service,
        db,
        params,
        verifiedCaller,
        undefined
      )
      if (request.requireStructuredMode && mode.mode !== 'structured') {
        return {
          kind: 'unavailable',
          reason: `Agent ${request.candidate.agent} is not available in structured chat mode (${mode.detail}).`
        }
      }
      let receipt: unknown
      try {
        receipt = await startLocalWorker({
          params,
          runtime: host.service,
          db,
          bindRun: () => {
            const bound = db.runs.getRun(task.run_id)
            if (!bound) {
              throw new Error(`Run ${task.run_id} not found`)
            }
            return bound
          },
          taskDeps: undefined,
          coordinator: null,
          callerSession: verifiedCaller,
          existingTask: task,
          mode,
          chatLineage: chatLineage || priorDispatch?.chat_lineage === 1,
          helperCreator,
          parentPermission: { agent: request.candidate.agent, mode: request.permissionMode },
          resumeBrief: request.resumeBrief,
          quotaPool: request.quotaPool,
          ...(request.requireStructuredMode ? { requireStructuredMode: true as const } : {})
        })
      } catch (error) {
        if (
          error instanceof OrchestrationError &&
          error.code === 'worker_agent_unavailable' &&
          typeof error.data === 'object' &&
          error.data !== null &&
          'effectsApplied' in error.data &&
          error.data.effectsApplied === false
        ) {
          return { kind: 'unavailable', reason: error.message }
        }
        return { kind: 'failed', reason: errorMessage(error) }
      }
      return parseStartLocalWorkerReceipt(receipt)
    }
  })
  const reportDeps: WorkerTurnStopReportDeps = {
    getDb: () => orchestration.openedDb,
    isWaitingForMail: (mailbox) => input.messageWaiters.has(mailbox),
    redirectedMailWaits: new RedirectedMailWaits(host.service, () => input.messageWaiters),
    notify: (...report) => mail.orchestrationMailboxNotifications.notifyWorkerReport(...report),
    retryGoneReport: (dispatchId, retry) =>
      mail.mailPointerRepointScheduler.retryGoneReport(dispatchId, retry),
    ...coordinatorMailboxDeps(
      () => orchestration.openedDb,
      (mailbox) => mail.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
    ),
    coordinatorApprovals: () => orchestration.coordinatorApprovalsEnabled(),
    recoverWorkerQuotaExhaustion,
    ...hostWorkerTurnStopDeps(() => reportDeps)
  }
  return reportDeps
}

function createModelWaits(
  { orchestration, records, input, screens }: AgentWorkersDeps,
  reportDeps: WorkerTurnStopReportDeps
) {
  return {
    chatModelWait: new ChatWorkerModelWait({
      ...reportDeps,
      getDb: () => orchestration.getExistingOrchestrationDb(),
      isWaitingForQuestion: (dispatchId) => input.messageWaiters.hasQuestionAnswerWait(dispatchId)
    }),
    terminalModelWait: new TerminalWorkerModelWait({
      getDb: () => orchestration.openedDb,
      getTerminalHandleForPaneKey: (paneKey) => records.getTerminalHandleForPaneKey(paneKey),
      resolvePtyId: (handle) => records.resolveLeafForHandle(handle)?.ptyId,
      readLogicalScreenLines: (ptyId) => screens.terminalScreens.readLogicalLines(ptyId),
      reportDeps
    })
  }
}

function createUnconfirmedStarts(
  { host, orchestration, queries, input }: AgentWorkersDeps,
  reportDeps: WorkerTurnStopReportDeps
) {
  return new UnconfirmedWorkerStartReporter({
    reportDeps,
    getDb: () => orchestration.getExistingOrchestrationDb(),
    settleRestartCutStart: (db, dispatchId) => settleRestartCutStart(db, dispatchId, host.service),
    readTerminal: (handle, options) => queries.readTerminal(handle, options),
    readPromptAftermath: (...prompt) => input.readTerminalAgentPromptAftermath(...prompt)
  })
}

function createLaunchers({ host, catalog }: AgentWorkersDeps) {
  return new WorkerAgentLaunchers({
    getStore: () => host.store,
    requireStore: () => host.requireStore(),
    resolveRepoSelector: (selector) => catalog.resolveRepoSelector(selector),
    resolveLaunchScope: (selector) => catalog.resolveTerminalWorkspaceLaunchScope(selector),
    getLaunchPlatform: (scope) => catalog.getAgentLaunchPlatformForWorkspace(scope),
    getRuntimeId: () => host.runtimeId
  })
}

function createSetupTerminals(
  { records, output, input }: AgentWorkersDeps,
  completionTokens: Map<string, string>
) {
  return new SetupTerminalCompletion({
    getPtyIdForHandle: (handle) => records.getTerminalPtyIdForHandle(handle),
    completionTokens,
    readRecentOutput: (ptyId) => output.recentPtyOutputs.read(ptyId),
    readRecordedExitCode: (ptyId) => records.ptysById.get(ptyId)?.lastExitCode ?? null,
    subscribeToTerminalData: (ptyId, listener) => output.subscribeToTerminalData(ptyId, listener),
    waitForTerminal: (handle, options) => input.waitForTerminal(handle, options)
  })
}

function createProviderSession({ host, records, agents, ptyHost, launches }: AgentWorkersDeps) {
  return new WorkerTerminalProviderSession({
    getPaneKey: (handle) => records.getTerminalPaneKey(handle),
    getProcessIncarnation: (handle) => records.getTerminalProcessIncarnation(handle),
    getPtyId: (handle) => agents.getTerminalAgentStatusPtyId(handle),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getWslDistro: (ptyId) => ptyHost.wslDistroOf(ptyId),
    getLaunchStatement: (paneKey, report) =>
      launches.getLaunchStatementForPaneKey(paneKey, report, true),
    getPaneStatuses: (paneKey) => host.inputs.getPublicAgentStatusSnapshotForPane?.(paneKey) ?? []
  })
}

function createStopInput({ orchestration, records, input, mail }: AgentWorkersDeps) {
  return new WorkerStopInputQueue({
    getPtyId: (handle) => records.getTerminalPtyIdForHandle(handle),
    inputHolds: () => input.terminalInputHolds,
    runFacts: () => records.terminalRunFacts,
    pointerDelivery: () => mail.orchestrationMailboxPointerDelivery,
    hasPendingPointer: (ptyId) =>
      orchestration.openedDb?.mailboxPointers.hasPendingMailboxPointerForPty(ptyId),
    deliverMail: (ptyId) => mail.deliverPendingMessagesForPty(ptyId)
  })
}

/** The execution host observes its own panes, so local, SSH and paired-server workers are all seen. */
function createTurnStops(
  { records, agents, screens, input, queries, usageLimits }: AgentWorkersDeps,
  reportDeps: WorkerTurnStopReportDeps
) {
  const terminalWorkerResolution = {
    getDb: () => reportDeps.getDb(),
    getHandle: (paneKey: string) => records.getTerminalHandleForPaneKey(paneKey),
    getProcessIncarnation: (handle: string) => records.getTerminalProcessIncarnation(handle)
  }
  const approvals = createRuntimeTerminalWorkerApprovals({
    workerTurnStopReportDeps: reportDeps,
    terminalWorkerResolution,
    getPtyRecordForPaneKey: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
    readCaughtUpRuledScreen: (ptyId) => screens.trustedScreens.read(ptyId),
    readAgentType: (paneKey) => agents.agentTransitions.latestRow(paneKey)?.agentType,
    isPaneWorking: (paneKey) => agents.agentTransitions.phaseOf(paneKey) === 'working',
    sendTerminal: (handle, action, options) => input.sendTerminal(handle, action, options),
    setTimer: startUnrefTimeout
  })
  const turnStops = new TerminalWorkerTurnStops({
    ...reportDeps,
    ...terminalWorkerResolution,
    readHookRow: (paneKey) => agents.agentTransitions.latestRow(paneKey),
    awaitLimitSwitch: (key, at) => usageLimits().terminalUsageLimit.awaitLimitSwitch(key, at),
    classifyLimit: (row, now) => usageLimits().terminalUsageLimit.classifyLimit(row, now),
    setTimer: startUnrefTimeout,
    readScreen: (handle) => queries.readTerminal(handle, { screen: true, limit: 15 }),
    takeOpenApproval: (paneKey, dispatchId) => approvals.takeOpenApproval(paneKey, dispatchId),
    markApprovalReported: (approvalId) => approvals.markReported(approvalId)
  })
  return { approvals, turnStops }
}
