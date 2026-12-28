import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { readRunRemovedWork } from '../../../../orchestration/db/reset/removed-orchestration-work-read'
import { boundRunWorkerNext } from '../../../../orchestration/db/runs/worker-run-binding'
import { assertCallerHandleMatchesEvidence, resolveOrchestrationCaller } from './run-scope'
import { exposeRun } from './run-receipt'
import { listRunSenders } from '../../../../orchestration/db/runs/run-sender-grants'
import { describeDisplacedCoordinator } from './displaced-coordinator'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import { currentDispatchAssigneeRun } from '../messaging/recipient-routing'
import {
  RunCreateParams,
  RunCurrentParams,
  RunListParams,
  RunShowParams,
  RunUseParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-runs-params'

function cancelBoundDispatchWaiters(
  runtime: OrcaRuntimeService,
  caller: OrchestrationCallerIdentity,
  runId: string
): void {
  const db = runtime.getOrchestrationDb()
  const dispatch = db.dispatchLookup.getActiveDispatchForIdentity(
    caller.address,
    caller.paneKey ?? undefined
  )
  if (dispatch && currentDispatchAssigneeRun(runtime, db, dispatch)?.id === runId) {
    // Only the default inbox moved to the Run; a check that named the Dispatch still reads it.
    runtime.cancelMessageWaiters(`dispatch:${dispatch.id}`, { keepNamed: true })
  }
}

/** Create a Run and bind it to the caller, as `run-create` does; one-step `worker-start` reuses it. */
export function createBoundRun(
  runtime: OrcaRuntimeService,
  caller: OrchestrationCallerIdentity,
  from: string,
  objective: string,
  shared = false
): RunRow {
  const run = runtime.getOrchestrationDb().runs.createRun({
    objective,
    shared,
    coordinatorHandle: caller.terminalHandle,
    coordinatorPaneKey: caller.paneKey,
    coordinatorOrcaSessionId: caller.orcaSessionId
  })
  // The earlier Run keeps this consumer, so only waiters that plain check now redirects end.
  runtime.cancelMessageWaiters(from)
  cancelBoundDispatchWaiters(runtime, caller, run.id)
  return run
}

export const ORCHESTRATION_RUN_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.runCreate',
    access: { kind: 'localOnly', caller: 'from', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunCreateParams,
    handler: (params, { orchestrationCompatibilityEvidence, orchestrationCaller, runtime }) => {
      const caller = resolveOrchestrationCaller(runtime, {
        callerTerminalHandle: params.from,
        callerEvidence: orchestrationCompatibilityEvidence,
        callerSession: orchestrationCaller,
        requireStablePane: true
      })
      return {
        run: exposeRun(
          createBoundRun(runtime, caller, params.from, params.objective, params.shared)
        )
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.runUse',
    access: { kind: 'localOnly', caller: 'from', targets: { id: 'run' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunUseParams,
    handler: (
      params,
      {
        runtime,
        legacyCoordinatorAuthority,
        orchestrationCompatibilityEvidence,
        orchestrationCompatibilityCallerAuthority: callerAuthority,
        orchestrationCaller
      }
    ) => {
      const caller = resolveOrchestrationCaller(runtime, {
        callerTerminalHandle: params.from,
        callerEvidence: orchestrationCompatibilityEvidence,
        callerAuthority,
        callerSession: orchestrationCaller,
        requireStablePane: true,
        evidenceAssertedByCaller: true
      })
      const db = runtime.getOrchestrationDb()
      // Why: bindRun fences workers and rejects the flag on ordinary Runs before any effect.
      const takeoverNeedsAuthority =
        params.takeoverLegacy &&
        (db.runs.getRun(params.id)?.legacy !== 0 ||
          db.legacyPrincipals.getLegacyAdoption()?.adopted_run_id === params.id)
      if (
        takeoverNeedsAuthority &&
        (callerAuthority?.terminalHandle !== params.from ||
          callerAuthority.paneKey !== caller.paneKey)
      ) {
        throw new OrchestrationError(
          'legacy_read_only',
          'Legacy takeover must be invoked by the live coordinator agent terminal it will bind. No effects were applied.',
          { effectsApplied: false }
        )
      }
      assertCallerHandleMatchesEvidence(runtime, params.from, orchestrationCompatibilityEvidence)
      const priorRuns = db.runs.runsBoundToCoordinator(caller)
      const before = db.runs.getRun(params.id)
      const run = db.runBindings.bindRun({
        runId: params.id,
        coordinatorHandle: caller.terminalHandle,
        coordinatorPaneKey: caller.paneKey,
        coordinatorOrcaSessionId: caller.orcaSessionId,
        takeoverLegacy: params.takeoverLegacy,
        legacyCoordinatorAuthority
      })
      if (!run) {
        throw new OrchestrationError(
          'run_not_found',
          `Run ${params.id} was not found or is inspect-only.`
        )
      }
      runtime.cancelMessageWaiters(params.from)
      cancelBoundDispatchWaiters(runtime, caller, run.id)
      // Shared membership changes leave other readers' deliveries and waits intact.
      const moved = [
        ...new Set([
          ...(!run.shared ? [params.id] : []),
          ...priorRuns.filter((prior) => !prior.shared).map((prior) => prior.id)
        ])
      ].map((runId) => `run:${runId}`)
      moved.forEach((mailbox) => runtime.cancelMessageWaiters(mailbox))
      for (const prior of priorRuns) {
        if (prior.shared && prior.id !== run.id) {
          runtime.cancelDepartedMessageWaiters(`run:${prior.id}`)
        }
      }
      // The former coordinator's waiting report cards are the new one's mail now.
      runtime.withdrawStaleChatMail(moved)
      const previousCoordinator = describeDisplacedCoordinator(runtime, db, before, caller)
      return { run: exposeRun(run), ...(previousCoordinator ? { previousCoordinator } : {}) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.runCurrent',
    access: { kind: 'reads', caller: 'from', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunCurrentParams,
    handler: (params, { orchestrationCompatibilityEvidence, orchestrationCaller, runtime }) => {
      const caller = resolveOrchestrationCaller(runtime, {
        callerTerminalHandle: params.from,
        callerEvidence: orchestrationCompatibilityEvidence,
        callerSession: orchestrationCaller,
        requireStablePane: true
      })
      const db = runtime.getOrchestrationDb()
      const run = db.runs.getCurrentRunForCoordinator(caller)
      if (!run) {
        return { run: null }
      }
      const next = boundRunWorkerNext(db, caller, run.id)
      return { run: exposeRun(run), ...(next ? { next } : {}) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.runList',
    access: { kind: 'reads', targets: {}, collection: true },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunListParams,
    handler: (params, { runtime }) => {
      const listed = runtime.getOrchestrationDb().runs.listRuns(params)
      return { ...listed, runs: listed.runs.map(exposeRun) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.runShow',
    access: { kind: 'reads', targets: { id: 'run' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RunShowParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const run = db.runs.getRun(params.id)
      if (!run) {
        throw new OrchestrationError('run_not_found', `Run ${params.id} was not found.`)
      }
      const removedWork = readRunRemovedWork(db.db, run.id, params)
      const senders = listRunSenders(db, run)
      return {
        run: exposeRun(run),
        ...(senders.length > 0 ? { senders } : {}),
        ...(removedWork ? { removedWork } : {})
      }
    }
  })
]
