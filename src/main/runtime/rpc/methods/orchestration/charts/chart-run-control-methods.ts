import {
  ChartGateRejectParams,
  ChartSeatPromoteParams,
  ChartSeatRebindParams,
  ChartStartParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-charts-params'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { startChartRun } from '../../../../orchestration/charts/chart-compiler'
import {
  promoteChartSeat,
  rebindChartSeat
} from '../../../../orchestration/charts/chart-seat-control'
import { rejectPipelineStageHandoff } from '../../../../orchestration/charts/pipeline-gate-controller'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { isPersonCaller } from '../access/worker-approval-access'
import { assertLifecycleCallerIsNotAnotherParty } from '../messaging/lifecycle-caller-fence'
import { assertCallerHandleMatchesEvidence, orchestrationCallerIdentity } from '../runs/run-scope'

function requireChartControlOwner({ ctx }: { ctx: RpcContext }): void {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'owner_required',
      'Use Orca to start charts or rebind/promote team seats.'
    )
  }
}

export const ORCHESTRATION_CHART_RUN_CONTROL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chartStart',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartControlOwner },
    params: ChartStartParams,
    handler: async (params, ctx) => startChartRun(params, ctx)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartGateReject',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'writes', caller: 'from', targets: { dispatch: 'dispatch' } },
    params: ChartGateRejectParams,
    handler: async (params, ctx) => {
      const db = ctx.runtime.getOrchestrationDb()
      const person = isPersonCaller(ctx)
      let callerHandle = ctx.orchestrationCaller ? ctx.orchestrationCaller.address : params.from
      let callerPaneKey: string | undefined = ctx.orchestrationCaller?.paneKey ?? undefined
      if (!person && !ctx.orchestrationCaller) {
        callerHandle ??=
          ctx.orchestrationCompatibilityCallerAuthority?.terminalHandle ??
          ctx.orchestrationCompatibilityEvidence?.terminalHandle
        if (callerHandle) {
          assertCallerHandleMatchesEvidence(
            ctx.runtime,
            callerHandle,
            ctx.orchestrationCompatibilityEvidence
          )
          const reporter = resolveWorkerReporterIdentity(ctx.runtime, db, {
            from: callerHandle,
            authority: ctx.orchestrationCompatibilityCallerAuthority,
            hasSessionCaller: false,
            evidence: ctx.orchestrationCompatibilityEvidence,
            candidateDispatchId: params.dispatch
          })
          const sender = orchestrationCallerIdentity(ctx.runtime, {
            handle: callerHandle,
            session: undefined,
            paneKey: reporter.paneKey
          })
          callerPaneKey = sender.paneKey ?? undefined
          assertLifecycleCallerIsNotAnotherParty(ctx.runtime, {
            from: callerHandle,
            fromPaneKey: callerPaneKey,
            evidence: ctx.orchestrationCompatibilityEvidence
          })
          if (!ctx.orchestrationCompatibilityCallerAuthority && reporter.unrecoveredStaleWorker()) {
            throw new OrchestrationError(
              'forbidden',
              'Terminal caller identity could not be verified for quality gate rejection.'
            )
          }
        }
      }
      return rejectPipelineStageHandoff(runtimeFromContext(ctx), db, {
        dispatchId: params.dispatch,
        reason: params.reason,
        isPerson: person,
        callerHandle,
        callerPaneKey,
        callerSessionId: sessionCallerOf(ctx.orchestrationCaller)?.orcaSessionId
      })
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartSeatRebind',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartControlOwner },
    params: ChartSeatRebindParams,
    handler: async (params, ctx) => rebindChartSeat(params, ctx)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartSeatPromote',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartControlOwner },
    params: ChartSeatPromoteParams,
    handler: (params, { runtime }) => promoteChartSeat(runtime.getOrchestrationDb(), params)
  })
]

function runtimeFromContext(ctx: RpcContext) {
  return ctx.runtime
}
