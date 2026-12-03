import type {
  PipelineV2Definition,
  PipelineV2Template
} from '../../../../shared/pipelines/v2/pipeline-v2-contracts'
import { layoutCanvasGraph, type CanvasArc, type CanvasNode } from './workflow-canvas-graph'

export function projectLegacyPipelineGraph(template: PipelineV2Template | PipelineV2Definition) {
  const byId = new Map(template.stages.map(({ id }, index) => [id, index] as const))
  const nodes = template.stages.map((stage, index): CanvasNode => {
    const arcs = stage.outcomes.map((outcome, edge): CanvasArc => {
      const target =
        outcome.target.kind === 'stage'
          ? byId.get(outcome.target.stageId)
          : outcome.target.kind === 'next' && index + 1 < template.stages.length
            ? index + 1
            : 'completed'
      return {
        key: `${stage.id}:${outcome.id}`,
        node: index,
        edge,
        id: outcome.id,
        target,
        targetLabel: typeof target === 'number' ? template.stages[target].title : (target ?? ''),
        condition: false,
        kind:
          stage.kind === 'checks' && stage.checkOutcomeMap.failed === outcome.id
            ? 'failed'
            : 'accepted'
      }
    })
    if (stage.ownerGate.enabled) {
      const target = byId.get(stage.ownerGate.reworkTargetStageId)
      arcs.push({
        key: `${stage.id}:owner-rework`,
        node: index,
        id: 'owner',
        target,
        targetLabel:
          target === undefined
            ? stage.ownerGate.reworkTargetStageId
            : template.stages[target].title,
        condition: true,
        kind: 'owner'
      })
    }
    return {
      key: stage.id,
      id: stage.id,
      title: stage.title,
      index,
      raw: {},
      kind: stage.kind === 'agent' ? 'model' : stage.kind,
      arcs
    }
  })
  const entry = byId.get(template.entryStageId)
  if (entry !== undefined) {
    layoutCanvasGraph(nodes, nodes[entry])
  }
  return { nodes, entry }
}
