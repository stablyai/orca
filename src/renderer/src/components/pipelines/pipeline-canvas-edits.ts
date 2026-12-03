import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  PipelineJson,
  PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import { PipelineEdge } from '../../../../shared/pipelines/v3/pipeline-conditions'
import { validateWorkflowBindings } from '../../../../shared/pipelines/v3/workflow-bindings'
import { WorkflowPlan, workflowId } from '../../../../shared/pipelines/v3/workflow-contract'
import {
  canvasFallbackIndex,
  editCanvasPlan,
  editCanvasStage,
  jsonList,
  jsonObject,
  newCanvasEdge,
  readCanvasDocument,
  jsonString,
  type CanvasDocument
} from './workflow-canvas-document'
import {
  projectWorkflowGraph,
  type CanvasArc,
  type CanvasDiagnostic,
  type CanvasNode,
  type CanvasSelection
} from './workflow-canvas-graph'

export function canvasChain(nodes: readonly CanvasNode[], entry: number | undefined) {
  const order: CanvasNode[] = []
  const visited = new Set<number>()
  let index = entry
  while (index !== undefined && !visited.has(index)) {
    const node = nodes[index]
    const accepted = node.arcs.filter(({ kind }) => kind === 'accepted')
    if (
      node.arcs.length !== jsonList(node.raw.edges).length ||
      !jsonList(node.raw.edges).every((edge) => PipelineEdge.safeParse(edge).success) ||
      accepted.length !== 1 ||
      node.arcs.some(
        ({ condition, kind, target }) =>
          condition ||
          target === undefined ||
          (kind !== 'accepted' && (kind !== 'failed' || target !== 'failed'))
      ) ||
      node.arcs.filter(({ kind }) => kind === 'failed').length > 1
    ) {
      return undefined
    }
    order.push(node)
    visited.add(index)
    const target = accepted[0].target
    if (target === 'completed' && order.length === nodes.length) {
      return order
    }
    index = typeof target === 'number' ? target : undefined
  }
  return undefined
}

export function reorderCanvasChain(canvas: CanvasDocument, ordered: readonly CanvasNode[]) {
  const indices = new Map(ordered.map(({ id }, index) => [id, index]))
  const bindings = WorkflowPlan.shape.outputs
  const checkBindings = (value: unknown, consumer: number) => {
    const parsed = bindings.safeParse(value)
    if (!parsed.success) {
      return false
    }
    return Object.values(parsed.data).every((binding) => {
      if (binding.from === 'runInput') {
        return true
      }
      const producer = indices.get(binding.stageId)
      return producer !== undefined && producer < consumer
    })
  }
  if (
    !checkBindings(canvas.plan.outputs, ordered.length) ||
    ordered.some((node, index) => !checkBindings(node.raw.inputs, index))
  ) {
    return undefined
  }
  const stages = ordered.map((node, index) => {
    const next = ordered[index + 1]
    const to: PipelineJsonObject = next ? { stageId: next.id } : { end: 'completed' }
    return {
      ...node.raw,
      edges: jsonList(node.raw.edges).map((edge) => {
        const data = jsonObject(edge)
        return data.on === 'accepted' ? { ...data, to } : edge
      })
    }
  })
  return editCanvasPlan(canvas, { entryStageId: ordered[0].id, stages })
}

export function canUseCanvasPort(nodes: readonly CanvasNode[], node: CanvasNode) {
  return (
    workflowId.safeParse(node.id).success &&
    nodes.filter(({ id }) => id === node.id).length === 1 &&
    !nodes.some(({ arcs }) =>
      arcs.some(({ kind, target }) => kind === 'child' && target === node.index)
    )
  )
}

export type CanvasConnectionIssue =
  | 'self'
  | 'stage'
  | 'duplicate'
  | 'graph'
  | 'bindings'
  | 'unreachable'

export type CanvasConnectionEdit = {
  text: string
  selection: CanvasSelection
  outcome: 'accepted' | 'failed' | 'conditional' | 'redirect'
}

type CanvasConnection =
  | {
      edits: CanvasConnectionEdit[]
      current?: CanvasArc
      redirectIssue?: CanvasConnectionIssue
    }
  | { issue: CanvasConnectionIssue }

export function proposeCanvasConnection(
  canvas: CanvasDocument,
  nodes: readonly CanvasNode[],
  source: CanvasNode,
  target: CanvasNode
): CanvasConnection {
  if (source.index === target.index) {
    return { issue: 'self' }
  }
  if (
    !canUseCanvasPort(nodes, source) ||
    !canUseCanvasPort(nodes, target) ||
    !Array.isArray(source.raw.edges)
  ) {
    return { issue: 'stage' }
  }
  const edges = source.raw.edges
  const acceptedIndex = canvasFallbackIndex(edges, 'accepted')
  const current = source.arcs.find(({ edge }) => edge === acceptedIndex)
  if (current?.target === target.index) {
    return { issue: 'duplicate' }
  }
  const before = projectWorkflowGraph(canvas).diagnostics
  const outcomes: CanvasConnectionEdit['outcome'][] = current
    ? ['redirect', 'conditional']
    : ['accepted']
  if (current && canvasFallbackIndex(edges, 'failed') === -1) {
    outcomes.push('failed')
  }
  const edits: CanvasConnectionEdit[] = []
  let issue: CanvasConnectionIssue | undefined
  let redirectIssue: CanvasConnectionIssue | undefined
  for (const outcome of outcomes) {
    const next = edges.slice()
    let index = acceptedIndex
    if (outcome === 'redirect') {
      const previous = PipelineEdge.safeParse(edges[index])
      if (!previous.success) {
        issue = redirectIssue = 'graph'
        continue
      }
      next[index] = { ...jsonObject(edges[index]), to: { stageId: target.id } }
    } else {
      if (
        outcome === 'conditional' &&
        source.arcs.some((arc) => {
          const condition =
            arc.edge === undefined ? {} : jsonObject(jsonObject(edges[arc.edge]).when)
          return (
            arc.target === target.index &&
            arc.kind === 'accepted' &&
            condition.op === 'present' &&
            condition.key === ''
          )
        })
      ) {
        issue ??= 'duplicate'
        continue
      }
      const { edge, index: insertion } = newCanvasEdge(
        `route-${createNonSecureContextUuid()}`,
        edges,
        outcome
      )
      index = insertion
      next.splice(index, 0, { ...edge, to: { stageId: target.id } })
    }
    const result = validateCanvasConnection(canvas, source, next, index, before)
    if ('issue' in result) {
      issue ??= result.issue
      if (outcome === 'redirect') {
        redirectIssue = result.issue
      }
    } else {
      edits.push({ ...result, outcome })
    }
  }
  return edits.length ? { edits, current, redirectIssue } : { issue: issue ?? 'graph' }
}

function validateCanvasConnection(
  canvas: CanvasDocument,
  source: CanvasNode,
  edges: PipelineJson[],
  index: number,
  before: readonly CanvasDiagnostic[]
): Omit<CanvasConnectionEdit, 'outcome'> | { issue: CanvasConnectionIssue } {
  const text = editCanvasStage(canvas, source.index, { edges })
  const updated = readCanvasDocument(text)!
  const { diagnostics } = projectWorkflowGraph(updated)
  const newlyReported = ({ code, selection }: CanvasDiagnostic) =>
    !before.some((item) => item.code === code && item.selection?.node === selection?.node)
  if (
    diagnostics.some(
      ({ code, selection }) =>
        selection?.node === source.index &&
        (code === 'edge-order' ||
          (selection.edge === index &&
            ['edge-shape', 'edge-target', 'edge-condition', 'edge-id', 'parallel-owner'].includes(
              code
            )))
    ) ||
    diagnostics.some((item) => item.code === 'unbounded-cycle' && newlyReported(item))
  ) {
    return { issue: 'graph' }
  }
  if (breaksCanvasBindings(canvas, updated)) {
    return { issue: 'bindings' }
  }
  if (diagnostics.some((item) => item.code === 'unreachable' && newlyReported(item))) {
    return { issue: 'unreachable' }
  }
  return {
    text,
    selection: { node: source.index, edge: index, edgeId: jsonString(jsonObject(edges[index]).id) }
  }
}

function breaksCanvasBindings(before: CanvasDocument, after: CanvasDocument) {
  const current = WorkflowPlan.safeParse(before.plan)
  const proposed = WorkflowPlan.safeParse(after.plan)
  if (!current.success || !proposed.success) {
    return false
  }
  const valid = (plan: WorkflowPlan, consumer?: WorkflowPlan['stages'][number]) => {
    try {
      validateWorkflowBindings(
        plan,
        consumer?.inputs ?? plan.outputs,
        consumer?.inputSchema ?? plan.outputSchema,
        consumer?.id
      )
      return true
    } catch {
      return false
    }
  }
  return (
    current.data.stages.some(
      (stage) => valid(current.data, stage) && !valid(proposed.data, stage)
    ) ||
    (valid(current.data) && !valid(proposed.data))
  )
}
