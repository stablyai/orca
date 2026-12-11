import type { ChartShape } from '../../../../shared/orchestration/charts/chart-schema'
import type { OrchestrationDb } from '../db/orchestration-db'

export type ChartPreambleSeatRef = {
  seatId: string
  role: string
}

export type ChartPreambleUpstreamGate = {
  edgeId: string
  fromSeatId: string
  fromRole: string
  maxRejectRounds: number
  criteria?: string
}

export type ChartPreambleContext = {
  chartName: string
  shape: ChartShape
  seatId: string
  role: string
  chainEndsHere?: boolean
  managerSeat?: ChartPreambleSeatRef
  subordinateSeats: readonly ChartPreambleSeatRef[]
  upstreamGate?: ChartPreambleUpstreamGate
}

export function resolveChartPreambleContext(
  db: OrchestrationDb,
  runId: string,
  taskId: string
): ChartPreambleContext | undefined {
  const blueprintRecord = db.getRunBlueprint(runId)
  if (!blueprintRecord) {
    return undefined
  }
  const binding = db.listSeatBindings(runId).find((row) => row.taskId === taskId)
  if (!binding) {
    return undefined
  }
  const seat = blueprintRecord.blueprint.seats.find((s) => s.id === binding.seatId)
  if (!seat) {
    return undefined
  }
  const seatById = new Map(blueprintRecord.blueprint.seats.map((s) => [s.id, s]))

  if (blueprintRecord.shape === 'hierarchy') {
    const incomingManagerEdge = blueprintRecord.blueprint.edges.find(
      (edge) => edge.kind === 'manages' && edge.target === seat.id
    )
    const managerDef = incomingManagerEdge ? seatById.get(incomingManagerEdge.source) : undefined
    const subordinateSeats = blueprintRecord.blueprint.edges
      .filter((edge) => edge.kind === 'manages' && edge.source === seat.id)
      .map((edge) => seatById.get(edge.target))
      .filter((child): child is NonNullable<typeof child> => child !== undefined)
      .map((child) => ({ seatId: child.id, role: child.role }))

    return {
      chartName: blueprintRecord.chartName,
      shape: 'hierarchy',
      seatId: seat.id,
      role: seat.role,
      ...(seat.chainEndsHere ? { chainEndsHere: true } : {}),
      ...(managerDef ? { managerSeat: { seatId: managerDef.id, role: managerDef.role } } : {}),
      subordinateSeats
    }
  }

  const gatedEdge = blueprintRecord.blueprint.edges.find(
    (edge) => edge.kind === 'handoff' && edge.target === seat.id && edge.gate?.enabled === true
  )
  const upstreamDef = gatedEdge ? seatById.get(gatedEdge.source) : undefined
  return {
    chartName: blueprintRecord.chartName,
    shape: 'pipeline',
    seatId: seat.id,
    role: seat.role,
    ...(seat.chainEndsHere ? { chainEndsHere: true } : {}),
    subordinateSeats: [],
    ...(gatedEdge?.gate && upstreamDef
      ? {
          upstreamGate: {
            edgeId: gatedEdge.id,
            fromSeatId: upstreamDef.id,
            fromRole: upstreamDef.role,
            maxRejectRounds: gatedEdge.gate.maxRejectRounds,
            ...(gatedEdge.gate.criteria ? { criteria: gatedEdge.gate.criteria } : {})
          }
        }
      : {})
  }
}

export function buildChartPreambleSection(
  ctx: ChartPreambleContext,
  cli: string,
  dispatchId: string
): string {
  const lines = [
    '',
    '=== ORCHESTRATION CHART ROLE ===',
    `Chart: ${ctx.chartName} (${ctx.shape})`,
    `Your seat: ${ctx.role} [${ctx.seatId}]`
  ]

  if (ctx.shape === 'hierarchy') {
    lines.push(
      ctx.managerSeat
        ? `Direct manager: ${ctx.managerSeat.role} [${ctx.managerSeat.seatId}] (send reports/questions here; never skip levels or message peers)`
        : 'Direct manager: None (top-level director — report final outcome to the Run coordinator)'
    )
    lines.push(
      ctx.subordinateSeats.length > 0
        ? `Direct subordinates: ${ctx.subordinateSeats.map((s) => `${s.role} [${s.seatId}]`).join(', ')}`
        : 'Direct subordinates: None (leaf seat — complete your own work and report upward)'
    )
    if (ctx.chainEndsHere) {
      lines.push(
        'Chain boundary: chainEndsHere is enabled — finish cleanly and report worker_done without delegating downstream.'
      )
    }
  } else {
    lines.push(
      'Pipeline stage: complete your stage and report worker_done so the next stage advances automatically.'
    )
    if (ctx.chainEndsHere) {
      lines.push(
        'Pipeline boundary: chainEndsHere is enabled — downstream stages stop after this seat.'
      )
    }
    if (ctx.upstreamGate) {
      lines.push(
        `Quality gate from ${ctx.upstreamGate.fromRole} [${ctx.upstreamGate.fromSeatId}] (max reject rounds: ${ctx.upstreamGate.maxRejectRounds}):`
      )
      if (ctx.upstreamGate.criteria) {
        lines.push(`Acceptance criteria: ${ctx.upstreamGate.criteria}`)
      }
      lines.push(
        `If upstream work does not meet criteria, reject it with: \`${cli} orchestration gate-reject --dispatch ${dispatchId} --reason "<specific rework feedback>"\``
      )
    }
  }

  lines.push('---')
  return `\n${lines.join('\n')}`
}
