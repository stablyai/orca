import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ChartPosition } from '../../../../../shared/orchestration/charts/chart-schema'
import type { ChartRoleTemplate } from './orchestration-chart-defaults'

type PositionChangeEntry = {
  id: string
  position?: { x: number; y: number }
  dragging?: boolean
}

export function parseDroppedChartRoleTemplate(raw: string): ChartRoleTemplate | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('id' in parsed) ||
      !('role' in parsed) ||
      !('agentId' in parsed) ||
      typeof parsed.id !== 'string' ||
      typeof parsed.role !== 'string' ||
      typeof parsed.agentId !== 'string' ||
      (parsed.agentId !== 'auto' && !isTuiAgent(parsed.agentId))
    ) {
      return null
    }
    const rawMode = 'workspaceMode' in parsed ? parsed.workspaceMode : undefined
    const workspaceMode =
      rawMode === 'current' ||
      rawMode === 'existing' ||
      rawMode === 'new-child' ||
      rawMode === 'new-top-level'
        ? rawMode
        : 'current'
    return {
      id: parsed.id,
      role: parsed.role,
      agentId: parsed.agentId,
      brief: 'brief' in parsed && typeof parsed.brief === 'string' ? parsed.brief : '',
      workspaceMode,
      shapes: ['hierarchy', 'pipeline']
    }
  } catch {
    return null
  }
}

export function partitionPositionChanges(
  posChanges: readonly PositionChangeEntry[],
  isLiveMode: boolean,
  liveRunId: string,
  seatPositionById: ReadonlyMap<string, ChartPosition>
): {
  livePatch: Map<string, ChartPosition>
  dragPatch: Map<string, ChartPosition>
  committedIds: string[]
  commitPositions: Record<string, ChartPosition>
} {
  const livePatch = new Map<string, ChartPosition>()
  const dragPatch = new Map<string, ChartPosition>()
  const committedIds: string[] = []
  const commitPositions: Record<string, ChartPosition> = Object.create(null)
  for (const ch of posChanges) {
    if (!ch.position) {
      continue
    }
    const rounded = {
      x: Math.round(ch.position.x),
      y: Math.round(ch.position.y)
    }
    if (isLiveMode) {
      livePatch.set(`${liveRunId}:${ch.id}`, rounded)
      continue
    }
    if (ch.dragging === false) {
      committedIds.push(ch.id)
      const current = seatPositionById.get(ch.id)
      if (current && (current.x !== rounded.x || current.y !== rounded.y)) {
        commitPositions[ch.id] = rounded
      }
    } else {
      dragPatch.set(ch.id, rounded)
    }
  }
  return { livePatch, dragPatch, committedIds, commitPositions }
}
