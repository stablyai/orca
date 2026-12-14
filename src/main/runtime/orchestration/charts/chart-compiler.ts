import { computeTopologicalSeatOrder } from '../../../../shared/orchestration/charts/chart-graph-topology'
import {
  validateChartAgainstWorkspaceKind,
  validateChartBlueprint
} from '../../../../shared/orchestration/charts/chart-graph-validation'
import type { ChartSetupSeatReceipt } from '../../../../shared/orchestration/charts/chart-live-types'
import {
  OrchestrationChartBlueprintSchema,
  type ChartScope,
  type OrchestrationChartBlueprint
} from '../../../../shared/orchestration/charts/chart-schema'
import { isValidChartSlug } from '../../../../shared/orchestration/charts/chart-slug'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { notifyChartRunChanged } from './chart-run-events'
import { validateRemoteChartSeatsBeforeStart } from './chart-remote-launch-validation'
import {
  buildSeatTaskSpec,
  launchSeatWorker,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'
import { listRepoCharts, readRepoChart } from './repo-chart-file-store'

export {
  buildSeatTaskSpec,
  launchSeatWorker,
  seatTargetWorktree,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'

export type StartChartRunInput = {
  chartId?: string
  slug?: string
  scope?: ChartScope
  blueprint?: OrchestrationChartBlueprint
  worktree: string
  objective?: string
  seatBriefOverrides?: Record<string, string>
}

export type StartChartRunResult = {
  runId: string
  blueprint: OrchestrationChartBlueprint
  seats: ChartSetupSeatReceipt[]
}

async function resolveStartBlueprint(
  db: OrchestrationDb,
  input: StartChartRunInput,
  workspace: { rootPath: string; projectId: string; isRemote: boolean }
): Promise<OrchestrationChartBlueprint> {
  if (input.blueprint) {
    return input.blueprint
  }
  const chartId = input.chartId?.trim()
  const slug = input.slug?.trim()
  if (!chartId && !slug) {
    throw new OrchestrationError('invalid_params', 'Provide blueprint, chartId, or slug to start.')
  }
  const readRepo = async (): Promise<OrchestrationChartBlueprint | null> => {
    if (workspace.isRemote) {
      if (input.scope === 'project') {
        throw new OrchestrationError(
          'unsupported_remote_workspace',
          'Project-local .orca/orchestration/*.yaml charts are unavailable on remote SSH workspaces.'
        )
      }
      return null
    }
    if (slug && isValidChartSlug(slug)) {
      const direct = await readRepoChart(workspace.rootPath, slug, workspace.projectId)
      if (direct) {
        return direct
      }
    }
    const listed = await listRepoCharts(workspace.rootPath, workspace.projectId)
    return (
      listed.charts.find(
        (c) =>
          (chartId !== undefined && c.id === chartId) || (slug !== undefined && c.slug === slug)
      ) ?? null
    )
  }

  let found: OrchestrationChartBlueprint | null = null
  if (input.scope === 'project') {
    found = await readRepo()
  } else if (input.scope === 'profile') {
    found =
      (chartId ? db.getProfileChart({ id: chartId })?.blueprint : null) ??
      (slug ? db.getProfileChart({ slug })?.blueprint : null) ??
      null
  } else {
    found = await readRepo()
    found ??=
      (chartId ? db.getProfileChart({ id: chartId })?.blueprint : null) ??
      (slug ? db.getProfileChart({ slug })?.blueprint : null) ??
      null
  }
  if (!found) {
    throw new OrchestrationError('not_found', `Orchestration chart "${chartId || slug}" not found.`)
  }
  return found
}

export async function startChartRun(
  input: StartChartRunInput,
  ctx: WorkerStartContext & { signal?: AbortSignal },
  options?: { launcher?: ChartSeatWorkerLauncher }
): Promise<StartChartRunResult> {
  const { runtime } = ctx
  const db = runtime.getOrchestrationDb()
  const scope = await runtime.showTerminalWorkspaceLaunchScope(input.worktree)
  const blueprint = await resolveStartBlueprint(db, input, {
    rootPath: scope.path,
    projectId: scope.repo?.id ?? scope.id,
    isRemote: scope.connectionId !== null
  })
  const rawOverrides = input.seatBriefOverrides
  const overriddenBlueprint: OrchestrationChartBlueprint = rawOverrides
    ? {
        ...blueprint,
        seats: blueprint.seats.map((seat) => {
          const override = Object.hasOwn(rawOverrides, seat.id) ? rawOverrides[seat.id] : undefined
          return override !== undefined ? { ...seat, brief: override } : seat
        })
      }
    : blueprint
  const schemaResult = OrchestrationChartBlueprintSchema.safeParse(overriddenBlueprint)
  if (!schemaResult.success) {
    throw new OrchestrationError(
      'invalid_chart',
      schemaResult.error.issues[0]?.message ?? 'Chart validation failed.',
      { issues: schemaResult.error.issues }
    )
  }
  const runBlueprint = schemaResult.data
  const validation = validateChartBlueprint(runBlueprint, { requireRunnable: true })
  if (!validation.valid) {
    throw new OrchestrationError(
      'invalid_chart',
      validation.errors[0]?.message ?? 'Chart validation failed.',
      { validation }
    )
  }
  const workspaceErrors = validateChartAgainstWorkspaceKind(runBlueprint, {
    isGitRepo: scope.repo !== null
  })
  if (workspaceErrors.length > 0) {
    throw new OrchestrationError(
      'folder_workspace_worktree_unsupported',
      workspaceErrors[0]!.message,
      { errors: workspaceErrors }
    )
  }
  validateRemoteChartSeatsBeforeStart(runBlueprint)
  if (ctx.signal?.aborted) {
    throw new OrchestrationError('request_aborted', 'Chart start was cancelled.')
  }

  const objective = input.objective?.trim() || runBlueprint.name
  const run = db.createRun({
    objective,
    coordinatorHandle: `chart_coord_${runBlueprint.slug}`,
    coordinatorPaneKey: null
  })
  db.saveRunBlueprintSnapshot({
    runId: run.id,
    chartId: runBlueprint.id,
    blueprint: runBlueprint,
    launchWorktreeId: scope.id
  })

  const seatById = new Map(runBlueprint.seats.map((s) => [s.id, s]))
  const incomingByTarget = new Map<string, string[]>()
  for (const edge of runBlueprint.edges) {
    const list = incomingByTarget.get(edge.target) ?? []
    list.push(edge.source)
    incomingByTarget.set(edge.target, list)
  }
  const order = computeTopologicalSeatOrder(runBlueprint.seats, runBlueprint.edges)
  const taskIdBySeatId = new Map<string, string>()

  for (const seatId of order) {
    const seat = seatById.get(seatId)!
    const incoming = incomingByTarget.get(seatId) ?? []
    const deps =
      runBlueprint.shape === 'pipeline'
        ? incoming
            .map((srcId) => taskIdBySeatId.get(srcId))
            .filter((id): id is string => Boolean(id))
        : undefined
    const parentId =
      runBlueprint.shape === 'hierarchy' && incoming[0]
        ? taskIdBySeatId.get(incoming[0])
        : undefined
    const task = db.createTask({
      runId: run.id,
      spec: buildSeatTaskSpec(runBlueprint, seat, objective),
      taskTitle: seat.role,
      displayName: seat.role,
      ...(deps?.length ? { deps } : {}),
      ...(parentId ? { parentId } : {})
    })
    taskIdBySeatId.set(seatId, task.id)
    db.upsertSeatBinding({ runId: run.id, seatId: seat.id, taskId: task.id, status: 'waiting' })
  }

  const receipts: ChartSetupSeatReceipt[] = []
  const entrySeatIds = order.filter((seatId) => (incomingByTarget.get(seatId)?.length ?? 0) === 0)
  for (const seatId of entrySeatIds) {
    const seat = seatById.get(seatId)!
    const taskId = taskIdBySeatId.get(seatId)!
    if (ctx.signal?.aborted) {
      db.upsertSeatBinding({ runId: run.id, seatId, taskId, status: 'failed' })
      receipts.push({
        seatId,
        role: seat.role,
        agentId: seat.agentId,
        status: 'failed',
        taskId,
        error: 'Chart start was cancelled.'
      })
      continue
    }
    receipts.push(
      await launchSeatWorker({
        runtime,
        db,
        run,
        blueprint: runBlueprint,
        seat,
        taskId,
        callerWorktreeId: scope.id,
        ctx,
        launcher: options?.launcher
      })
    )
  }

  for (const seatId of order) {
    if (entrySeatIds.includes(seatId)) {
      continue
    }
    const seat = seatById.get(seatId)!
    receipts.push({
      seatId,
      role: seat.role,
      agentId: seat.agentId,
      status: 'waiting',
      taskId: taskIdBySeatId.get(seatId)
    })
  }

  notifyChartRunChanged(db, run.id)
  return { runId: run.id, blueprint: runBlueprint, seats: receipts }
}
