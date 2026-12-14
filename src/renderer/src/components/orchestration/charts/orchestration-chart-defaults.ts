import {
  expectedEdgeKindForShape,
  type ChartSeat,
  type ChartSeatAgent,
  type ChartShape,
  type OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { normalizeChartSlug } from '../../../../../shared/orchestration/charts/chart-slug'
import { autoLayoutChartBlueprint } from './chart-auto-layout'

export type ChartRoleTemplate = {
  id: string
  role: string
  agentId: ChartSeatAgent
  brief: string
  workspaceMode: ChartSeat['workspaceMode']
  shapes: readonly ChartShape[]
}

export const CHART_ROLE_TEMPLATES: readonly ChartRoleTemplate[] = [
  {
    id: 'director',
    role: 'Director',
    agentId: 'codex',
    brief: 'Own architecture, delegate scoped workstreams, and synthesize the final answer.',
    workspaceMode: 'current',
    shapes: ['hierarchy']
  },
  {
    id: 'manager',
    role: 'Team Lead',
    agentId: 'claude',
    brief: 'Coordinate specialists and validate sub-tasks before reporting upward.',
    workspaceMode: 'new-child',
    shapes: ['hierarchy']
  },
  {
    id: 'planner',
    role: 'Planner',
    agentId: 'claude',
    brief:
      'Inspect the codebase and write an explicit implementation plan with verification steps.',
    workspaceMode: 'current',
    shapes: ['pipeline', 'hierarchy']
  },
  {
    id: 'implementer',
    role: 'Implementer',
    agentId: 'codex',
    brief: 'Implement the planned changes cleanly and verify locally before handing off.',
    workspaceMode: 'new-child',
    shapes: ['pipeline', 'hierarchy']
  },
  {
    id: 'reviewer',
    role: 'Reviewer',
    agentId: 'claude',
    brief:
      'Audit correctness, security, and edge cases; reject with actionable notes if incomplete.',
    workspaceMode: 'current',
    shapes: ['pipeline']
  },
  {
    id: 'tester',
    role: 'Verifier',
    agentId: 'gemini',
    brief: 'Execute tests and end-to-end checks; report pass/fail evidence clearly.',
    workspaceMode: 'current',
    shapes: ['pipeline', 'hierarchy']
  }
]

function newLocalId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

export function createDefaultChartBlueprint(
  shape: ChartShape,
  name?: string
): OrchestrationChartBlueprint {
  const now = new Date().toISOString()
  if (shape === 'hierarchy') {
    const label = name?.trim() || 'Hierarchy Team'
    return autoLayoutChartBlueprint({
      schemaVersion: 1,
      id: newLocalId('chart'),
      slug: normalizeChartSlug(label),
      name: label,
      shape: 'hierarchy',
      scope: 'profile',
      seats: [
        {
          id: 'director',
          role: 'Director',
          agentId: 'codex',
          brief: 'Coordinate specialists and synthesize final delivery.',
          workspaceMode: 'current',
          position: { x: 240, y: 40 }
        },
        {
          id: 'implementer',
          role: 'Implementer',
          agentId: 'claude',
          brief: 'Execute implementation changes in an isolated child worktree.',
          workspaceMode: 'new-child',
          position: { x: 100, y: 210 }
        },
        {
          id: 'verifier',
          role: 'Verifier',
          agentId: 'gemini',
          brief: 'Verify tests, lints, and acceptance criteria.',
          workspaceMode: 'current',
          position: { x: 380, y: 210 }
        }
      ],
      edges: [
        { id: 'e_dir_impl', source: 'director', target: 'implementer', kind: 'manages' },
        { id: 'e_dir_ver', source: 'director', target: 'verifier', kind: 'manages' }
      ],
      updatedAt: now
    })
  }
  const label = name?.trim() || 'Review Pipeline'
  return autoLayoutChartBlueprint({
    schemaVersion: 1,
    id: newLocalId('chart'),
    slug: normalizeChartSlug(label),
    name: label,
    shape: 'pipeline',
    scope: 'profile',
    seats: [
      {
        id: 'planner',
        role: 'Planner',
        agentId: 'claude',
        brief: 'Investigate codebase and produce a concise execution plan.',
        workspaceMode: 'current',
        position: { x: 40, y: 100 }
      },
      {
        id: 'builder',
        role: 'Builder',
        agentId: 'codex',
        brief: 'Implement the plan in a new branch and summarize changed files.',
        workspaceMode: 'new-child',
        position: { x: 340, y: 100 }
      },
      {
        id: 'reviewer',
        role: 'Reviewer',
        agentId: 'claude',
        brief: 'Audit implementation and reject back to Builder if any issue fails verification.',
        workspaceMode: 'current',
        position: { x: 640, y: 100 }
      }
    ],
    edges: [
      { id: 'e_plan_build', source: 'planner', target: 'builder', kind: 'handoff' },
      {
        id: 'e_build_rev',
        source: 'builder',
        target: 'reviewer',
        kind: 'handoff',
        gate: {
          enabled: true,
          maxRejectRounds: 2,
          criteria: 'All changed files typecheck and tests pass.'
        }
      }
    ],
    updatedAt: now
  })
}

export function createEmptyChartBlueprint(
  shape: ChartShape,
  name: string
): OrchestrationChartBlueprint {
  const cleanName =
    name.trim() || (shape === 'hierarchy' ? 'Untitled Hierarchy' : 'Untitled Pipeline')
  return {
    schemaVersion: 1,
    id: newLocalId('chart'),
    slug: normalizeChartSlug(cleanName),
    name: cleanName,
    shape,
    scope: 'profile',
    seats: [
      {
        id: 'lead',
        role: shape === 'hierarchy' ? 'Director' : 'Starter',
        agentId: 'codex',
        brief: '',
        workspaceMode: 'current',
        position: { x: 180, y: 120 }
      }
    ],
    edges: [],
    updatedAt: new Date().toISOString()
  }
}

export function convertChartBlueprintShape(
  blueprint: OrchestrationChartBlueprint,
  targetShape: ChartShape
): OrchestrationChartBlueprint {
  if (blueprint.shape === targetShape) {
    return blueprint
  }
  const expectedKind = expectedEdgeKindForShape(targetShape)
  const keptTargets = new Set<string>()
  const nextEdges = blueprint.edges.flatMap((edge) => {
    if (targetShape === 'hierarchy') {
      if (keptTargets.has(edge.target)) {
        return []
      }
      keptTargets.add(edge.target)
      return [{ id: edge.id, source: edge.source, target: edge.target, kind: expectedKind }]
    }
    return [{ ...edge, kind: expectedKind }]
  })
  return autoLayoutChartBlueprint({
    ...blueprint,
    shape: targetShape,
    edges: nextEdges,
    updatedAt: new Date().toISOString()
  })
}

export function blueprintSignature(blueprint: OrchestrationChartBlueprint): string {
  const { updatedAt: _ignored, ...rest } = blueprint
  return JSON.stringify(rest)
}

export function nextSeatId(blueprint: OrchestrationChartBlueprint, baseRole: string): string {
  const existing = new Set(blueprint.seats.map((s) => s.id))
  const stem = normalizeChartSlug(baseRole).replace(/-/g, '_').slice(0, 24) || 'seat'
  if (!existing.has(stem)) {
    return stem
  }
  for (let i = 2; i < 200; i += 1) {
    const candidate = `${stem}_${i}`
    if (!existing.has(candidate)) {
      return candidate
    }
  }
  return `${stem}_${Date.now()}`
}
