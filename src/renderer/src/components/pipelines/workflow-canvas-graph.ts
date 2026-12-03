import {
  pipelineJsonObject,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { PipelineEdge } from '../../../../shared/pipelines/v3/pipeline-conditions'
import { ParallelStageExtension } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import {
  workflowId,
  workflowRevision,
  WorkflowStage
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  canvasItemKey,
  canvasStageKind,
  jsonList,
  jsonObject,
  jsonString,
  type CanvasDocument
} from './workflow-canvas-document'

export type CanvasSelection = { node: number; edge?: number; edgeId?: string }

export type CanvasArc = {
  key: string
  node: number
  edge?: number
  id: string
  target: number | 'completed' | 'failed' | undefined
  targetLabel: string
  condition: boolean
  kind: 'accepted' | 'failed' | 'child' | 'invalid' | 'owner'
}

export type CanvasNode = {
  key: string
  index: number
  id: string
  title?: string
  raw: PipelineJsonObject
  kind: ReturnType<typeof canvasStageKind>
  arcs: CanvasArc[]
  depth?: number
}

export function layoutCanvasGraph(nodes: CanvasNode[], entry: CanvasNode) {
  entry.depth = 0
  const queue = [entry]
  for (const node of queue) {
    for (const { target } of node.arcs) {
      if (typeof target === 'number' && nodes[target].depth === undefined) {
        nodes[target].depth = (node.depth ?? 0) + 1
        queue.push(nodes[target])
      }
    }
  }
}

export type CanvasDiagnostic = {
  code:
    | 'stage-id'
    | 'entry'
    | 'stage-shape'
    | 'unsupported-stage'
    | 'parallel-shape'
    | 'parallel-child'
    | 'parallel-owner'
    | 'edge-shape'
    | 'edge-target'
    | 'edge-id'
    | 'edge-order'
    | 'edge-condition'
    | 'unreachable'
    | 'unbounded-cycle'
  label?: string
  selection?: CanvasSelection
}

export function projectWorkflowGraph(canvas: CanvasDocument) {
  const diagnostics: CanvasDiagnostic[] = []
  const nodeKeys = new Map<string, number>()
  const nodes = canvas.stages.map((raw, index): CanvasNode => {
    const stage = jsonObject(raw)
    const id = jsonString(stage.id)
    return {
      key: canvasItemKey(nodeKeys, id),
      index,
      raw: stage,
      id,
      kind: canvasStageKind(stage.kind),
      arcs: []
    }
  })
  const byId = new Map<string, CanvasNode | undefined>()
  for (const node of nodes) {
    if (!workflowId.safeParse(node.id).success || byId.has(node.id)) {
      diagnostics.push({ code: 'stage-id', label: node.id, selection: { node: node.index } })
      byId.set(node.id, undefined)
    } else {
      byId.set(node.id, node)
    }
  }
  const entry = byId.get(jsonString(canvas.plan.entryStageId))
  if (!entry) {
    diagnostics.push({ code: 'entry', label: jsonString(canvas.plan.entryStageId) })
  }
  const edgeIds = new Set<string>()
  const childOwners = new Map<number, number>()
  for (const node of nodes) {
    readStageArcs(node, byId, edgeIds, childOwners, diagnostics)
  }
  for (const node of nodes) {
    for (const arc of node.arcs) {
      if (arc.kind !== 'child' && typeof arc.target === 'number' && childOwners.has(arc.target)) {
        diagnostics.push({
          code: 'parallel-owner',
          label: arc.targetLabel,
          selection: { node: arc.node, edge: arc.edge }
        })
      }
    }
  }
  for (const [child, owner] of childOwners) {
    if (
      entry?.index === child ||
      nodes[child].arcs.length ||
      ['parallel', 'foreach'].includes(nodes[child].kind ?? '')
    ) {
      diagnostics.push({
        code: 'parallel-owner',
        label: nodes[child].id,
        selection: { node: owner }
      })
    }
  }
  if (entry) {
    layoutCanvasGraph(nodes, entry)
    for (const node of nodes) {
      if (node.depth === undefined) {
        diagnostics.push({ code: 'unreachable', label: node.id, selection: { node: node.index } })
      }
    }
  }
  for (const node of nodes) {
    const bounded =
      workflowRevision.safeParse(canvas.plan.maxVisits).success &&
      workflowRevision.safeParse(node.raw.maxVisits).success
    if (!bounded && hasCycleThrough(node, nodes)) {
      diagnostics.push({ code: 'unbounded-cycle', label: node.id, selection: { node: node.index } })
    }
  }
  return { nodes, entry: entry?.index, diagnostics }
}

function readStageArcs(
  node: CanvasNode,
  byId: Map<string, CanvasNode | undefined>,
  edgeIds: Set<string>,
  childOwners: Map<number, number>,
  diagnostics: CanvasDiagnostic[]
) {
  const { raw, kind, index, id } = node
  const fallbacks = new Set<PipelineEdge['on']>()
  const arcKeys = new Map<string, number>()
  const report = (code: CanvasDiagnostic['code'], label = id, edge?: number) =>
    diagnostics.push({ code, label, selection: { node: index, edge } })
  if (!kind) {
    report('unsupported-stage', jsonString(raw.kind) || id)
  } else if (kind === 'parallel' || kind === 'foreach') {
    const extension =
      kind === 'parallel'
        ? { kind, branches: raw.branches, concurrency: raw.concurrency, join: raw.join }
        : {
            kind,
            itemsInput: raw.itemsInput,
            itemKey: raw.itemKey,
            body: raw.body,
            concurrency: raw.concurrency,
            join: raw.join
          }
    if (!ParallelStageExtension.safeParse(extension).success) {
      report('parallel-shape')
    }
    const refs = kind === 'parallel' ? jsonList(raw.branches) : [raw.body]
    for (const ref of refs) {
      const member = jsonObject(ref)
      const stageId = jsonString(member.stageId)
      const child = byId.get(stageId)
      const key = jsonString(member.key) || jsonString(raw.itemKey)
      node.arcs.push({
        key: canvasItemKey(arcKeys, `${node.key}/child/${key}`),
        node: index,
        id: key,
        kind: 'child',
        target: child?.index,
        targetLabel: stageId,
        condition: false
      })
      if (!child) {
        report('parallel-child', stageId)
      } else if (childOwners.has(child.index) && childOwners.get(child.index) !== index) {
        report('parallel-owner', stageId)
      } else {
        childOwners.set(child.index, index)
      }
    }
  } else if (!WorkflowStage.safeParse(raw).success) {
    report('stage-shape')
  }
  if (!Array.isArray(raw.edges)) {
    report('edge-shape')
    return
  }
  for (const [edge, value] of raw.edges.entries()) {
    const parsed = PipelineEdge.safeParse(value)
    const data = jsonObject(value)
    const edgeId = jsonString(data.id)
    const to = jsonObject(data.to)
    const targetLabel = jsonString(to.stageId) || jsonString(to.end)
    const target =
      to.end === 'completed' || to.end === 'failed' ? to.end : byId.get(targetLabel)?.index
    node.arcs.push({
      key: canvasItemKey(arcKeys, `${node.key}/edge/${edgeId}`),
      node: index,
      edge,
      id: edgeId,
      target,
      targetLabel,
      kind: data.on === 'accepted' || data.on === 'failed' ? data.on : 'invalid',
      condition: Object.hasOwn(data, 'when')
    })
    if (!parsed.success) {
      report('edge-shape', edgeId, edge)
    }
    if (target === undefined || (data.on === 'failed' && to.end === 'completed')) {
      report('edge-target', targetLabel, edge)
    }
    if (edgeIds.has(edgeId)) {
      report('edge-id', edgeId, edge)
    }
    edgeIds.add(edgeId)
    if (parsed.success) {
      const { on, when } = parsed.data
      if (fallbacks.has(on)) {
        report('edge-order', edgeId, edge)
      }
      if (when && on === 'failed') {
        report('edge-condition', edgeId, edge)
      }
      if (!when) {
        fallbacks.add(on)
      }
    }
  }
}

function hasCycleThrough(node: CanvasNode, nodes: readonly CanvasNode[]) {
  const visited = new Set<number>()
  const pending = [node]
  for (const stage of pending) {
    for (const { kind, target } of stage.arcs) {
      if (kind === 'child' || typeof target !== 'number') {
        continue
      }
      if (target === node.index) {
        return true
      }
      if (!visited.has(target)) {
        visited.add(target)
        pending.push(nodes[target])
      }
    }
  }
  return false
}

export function canvasOperationPin(canvas: CanvasDocument, id: string) {
  const pins = jsonObject(canvas.document.operations)
  return Object.hasOwn(pins, id) && pipelineJsonObject(pins[id]) ? pins[id] : {}
}
