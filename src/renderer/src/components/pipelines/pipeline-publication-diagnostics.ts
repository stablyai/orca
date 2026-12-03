import type { CanvasSelection, CanvasNode } from './workflow-canvas-graph'

export type PipelineDiagnostic = {
  message: string
  path?: readonly PropertyKey[]
  selection?: CanvasSelection
  json?: boolean
}

export const noPipelineDiagnostics: readonly PipelineDiagnostic[] = []

export function diagnosticFromIssue(
  issue: { path: readonly PropertyKey[]; message: string },
  nodes: readonly CanvasNode[]
): PipelineDiagnostic {
  const path = issue.path[0] === 'plan' ? issue.path.slice(1) : issue.path
  const [stages, stage, edges, edge] = path
  const node =
    stages === 'stages' && typeof stage === 'number'
      ? nodes[stage]
      : stages === 'commands'
        ? nodes.find(({ id }) => id === stage)
        : undefined
  const arc =
    edges === 'edges' && typeof edge === 'number'
      ? node?.arcs.find((arc) => arc.edge === edge)
      : undefined
  return {
    ...issue,
    selection: node && { node: node.index, edge: arc?.edge },
    json: !node
  }
}

export function diagnosticField(diagnostic?: PipelineDiagnostic) {
  if (!diagnostic?.selection || !diagnostic.path) {
    return ''
  }
  const path = diagnostic.path[0] === 'plan' ? diagnostic.path.slice(1) : diagnostic.path
  return path.slice(diagnostic.selection.edge === undefined ? 2 : 4).join('.')
}
