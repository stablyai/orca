import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  ChartEdge,
  ChartSeat,
  ChartSeatAgent,
  OrchestrationChartBlueprint
} from '../../../../../../shared/orchestration/charts/chart-schema'
import {
  ChartGateRejectParams,
  ChartSeatPromoteParams,
  ChartSeatRebindParams,
  ChartStartParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-charts-params'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { launchSeatWorker, startChartRun } from '../../../../orchestration/charts/chart-compiler'
import { notifyChartRunChanged } from '../../../../orchestration/charts/chart-run-events'
import { resolveLiveSeatStatus } from '../../../../orchestration/charts/chart-run-snapshot-builders'
import { rejectPipelineStageHandoff } from '../../../../orchestration/charts/pipeline-gate-controller'
import { resolveChartRunWorktreeId } from '../../../../orchestration/charts/pipeline-stage-controller'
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

function parseOptionalSeatAgent(agentId: string | undefined): ChartSeatAgent | undefined {
  if (agentId === undefined) {
    return undefined
  }
  if (agentId === 'auto' || isTuiAgent(agentId)) {
    return agentId
  }
  throw new OrchestrationError('invalid_params', `Unknown agent id "${agentId}".`)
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
    handler: async (params, ctx) => {
      const { runtime } = ctx
      const db = runtime.getOrchestrationDb()
      const run = db.getRun(params.runId)
      const runBlueprint = db.getRunBlueprint(params.runId)
      if (!run || !runBlueprint) {
        throw new OrchestrationError('not_found', `Chart run "${params.runId}" not found.`)
      }
      const seatIndex = runBlueprint.blueprint.seats.findIndex((s) => s.id === params.seatId)
      if (seatIndex === -1) {
        throw new OrchestrationError('not_found', `Seat "${params.seatId}" not found in run.`)
      }
      const seat = runBlueprint.blueprint.seats[seatIndex]!
      const nextAgentId = parseOptionalSeatAgent(params.agentId)
      const updatedSeat: ChartSeat = {
        ...seat,
        ...(nextAgentId !== undefined ? { agentId: nextAgentId } : {}),
        ...(params.model?.trim() ? { model: params.model.trim() } : {}),
        ...(params.effort?.trim() ? { effort: params.effort.trim() } : {})
      }
      const updatedBlueprint: OrchestrationChartBlueprint = {
        ...runBlueprint.blueprint,
        seats: runBlueprint.blueprint.seats.map((entry, idx) =>
          idx === seatIndex ? updatedSeat : entry
        ),
        updatedAt: new Date().toISOString()
      }
      db.updateRunBlueprintSnapshot(params.runId, updatedBlueprint)

      const existingBinding = db.getSeatBinding(params.runId, params.seatId)
      if (params.terminal?.trim()) {
        const handle = params.terminal.trim()
        const sessionId = parseOrcaSessionAddress(handle)
        db.upsertSeatBinding({
          runId: params.runId,
          seatId: params.seatId,
          taskId: existingBinding?.taskId ?? null,
          dispatchId: existingBinding?.dispatchId ?? null,
          agentHandle: handle,
          orcaSessionId: sessionId,
          status: 'running'
        })
        notifyChartRunChanged(db, params.runId)
        return { rebound: true, mode: 'terminal' as const, seatId: params.seatId }
      }

      const taskId = existingBinding?.taskId
      if (!taskId) {
        throw new OrchestrationError('not_found', `Seat "${params.seatId}" has no bound task.`)
      }
      db.completeActiveDispatchesForTask(taskId)
      db.updateTaskStatus(taskId, 'ready')

      const bindings = db.listSeatBindings(params.runId)
      const callerWorktreeId = params.worktree?.trim()
        ? (await runtime.showTerminalWorkspaceLaunchScope(params.worktree.trim())).id
        : resolveChartRunWorktreeId(db, runBlueprint, bindings)

      const receipt = await launchSeatWorker({
        runtime,
        db,
        run,
        blueprint: updatedBlueprint,
        seat: updatedSeat,
        taskId,
        callerWorktreeId,
        ctx
      })
      notifyChartRunChanged(db, params.runId)
      return {
        rebound: receipt.status !== 'failed',
        mode: 'spawn' as const,
        seatId: params.seatId,
        receipt
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartSeatPromote',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartControlOwner },
    params: ChartSeatPromoteParams,
    handler: (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const runBlueprint = db.getRunBlueprint(params.runId)
      if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
        throw new OrchestrationError(
          'not_found',
          `Hierarchy chart run "${params.runId}" not found.`
        )
      }
      const { blueprint } = runBlueprint
      if (!blueprint.seats.some((s) => s.id === params.seatId)) {
        throw new OrchestrationError('not_found', `Seat "${params.seatId}" not found in run.`)
      }
      const managerEdge = blueprint.edges.find(
        (e) => e.kind === 'manages' && e.target === params.seatId
      )
      if (!managerEdge) {
        throw new OrchestrationError(
          'invalid_params',
          `Seat "${params.seatId}" is already a top-level seat.`
        )
      }
      const oldManagerId = managerEdge.source
      const oldManagerBinding = db.getSeatBinding(params.runId, oldManagerId)
      const oldManagerStatus = resolveLiveSeatStatus(db, params.runId, oldManagerId)
      if (oldManagerStatus !== 'failed' && oldManagerStatus !== 'vacant') {
        throw new OrchestrationError(
          'invalid_state',
          `Cannot promote "${params.seatId}" while manager "${oldManagerId}" is still ${oldManagerStatus}.`
        )
      }

      const rewiredEdges: ChartEdge[] = []
      const seenPairs = new Set<string>()
      for (const edge of blueprint.edges) {
        if (edge.kind !== 'manages') {
          rewiredEdges.push(edge)
          continue
        }
        if (edge.source === oldManagerId && edge.target === params.seatId) {
          continue
        }
        const nextSource = edge.source === oldManagerId ? params.seatId : edge.source
        const nextTarget = edge.target === oldManagerId ? params.seatId : edge.target
        if (nextSource === nextTarget) {
          continue
        }
        const pairKey = `${nextSource}\0${nextTarget}`
        if (seenPairs.has(pairKey)) {
          continue
        }
        seenPairs.add(pairKey)
        rewiredEdges.push({ ...edge, source: nextSource, target: nextTarget })
      }

      const updatedBlueprint: OrchestrationChartBlueprint = {
        ...blueprint,
        edges: rewiredEdges,
        updatedAt: new Date().toISOString()
      }
      db.updateRunBlueprintSnapshot(params.runId, updatedBlueprint)
      db.upsertSeatBinding({
        runId: params.runId,
        seatId: oldManagerId,
        taskId: oldManagerBinding?.taskId ?? null,
        dispatchId: oldManagerBinding?.dispatchId ?? null,
        agentHandle: oldManagerBinding?.agentHandle ?? null,
        orcaSessionId: oldManagerBinding?.orcaSessionId ?? null,
        status: 'vacant'
      })
      notifyChartRunChanged(db, params.runId)
      return {
        promoted: true,
        runId: params.runId,
        seatId: params.seatId,
        previousManagerSeatId: oldManagerId,
        blueprint: updatedBlueprint
      }
    }
  })
]

function runtimeFromContext(ctx: RpcContext) {
  return ctx.runtime
}
