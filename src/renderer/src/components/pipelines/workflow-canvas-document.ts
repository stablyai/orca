import {
  decodePipelineJson,
  encodePipelineJson,
  pipelineJsonObject,
  type PipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import type { DataSchema } from '../../../../shared/pipelines/v3/data-schema'
import type { PipelineEdge } from '../../../../shared/pipelines/v3/pipeline-conditions'
import type { ParallelStageExtension } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import type { WorkflowStage } from '../../../../shared/pipelines/v3/workflow-contract'
import type { WorkflowDraftAuthoring } from '../../../../shared/pipelines/v3/workflow-authoring-contract'

export type CanvasStageKind = WorkflowStage['kind'] | ParallelStageExtension['kind']

export type CanvasDocument = {
  document: PipelineJsonObject
  plan: PipelineJsonObject
  stages: PipelineJson[]
}

export function projectCanvasDocument(document: PipelineJson): CanvasDocument | undefined {
  if (
    pipelineJsonObject(document) &&
    pipelineJsonObject(document.plan) &&
    Array.isArray(document.plan.stages) &&
    document.plan.stages.length <= 64
  ) {
    return { document, plan: document.plan, stages: document.plan.stages }
  }
  return undefined
}

export function readCanvasDocument(text: string) {
  return projectCanvasDocument(decodePipelineJson(text))
}

export function jsonObject(value: PipelineJson | undefined): PipelineJsonObject {
  return pipelineJsonObject(value) ? value : {}
}

export function jsonList(value: PipelineJson | undefined): PipelineJson[] {
  return Array.isArray(value) ? value : []
}

export function jsonString(value: PipelineJson | undefined) {
  return typeof value === 'string' ? value : ''
}

export function canvasStageKind(value: PipelineJson | undefined): CanvasStageKind | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  switch (value) {
    case 'model':
    case 'operation':
    case 'parallel':
    case 'foreach':
      return value
    default:
      return undefined
  }
}

export function canvasItemKey(counts: Map<string, number>, id: string) {
  const occurrence = counts.get(id) ?? 0
  counts.set(id, occurrence + 1)
  return `${occurrence}:${id}`
}

const emptySchema: DataSchema = { type: 'object', additionalProperties: false }

export function newCanvasStage(kind: CanvasStageKind, id: string): PipelineJsonObject {
  const base = {
    id,
    maxVisits: 1,
    acceptance: { ownerGate: false },
    recovery: { unknown: 'reconcile', interrupted: 'ownerRetry' },
    inputs: {},
    inputSchema: emptySchema,
    outputSchema: emptySchema,
    edges: []
  } as const
  switch (kind) {
    case 'model':
      return {
        ...base,
        edges: [],
        kind,
        independent: true,
        evidenceProtocol: 'pinned-chat@1',
        executor: { agent: 'codex', model: { kind: 'default' }, session: { kind: 'fresh' } },
        prompt: ''
      } satisfies WorkflowStage
    case 'operation':
      return {
        ...base,
        edges: [],
        kind,
        target: { namespace: '', selector: 'runWorkspace' }
      } satisfies WorkflowStage
    case 'parallel':
    case 'foreach': {
      const policy = {
        concurrency: 1,
        join: { acceptance: 'all-complete', onFailure: 'hold', empty: 'hold' }
      } as const
      const extension: ParallelStageExtension =
        kind === 'parallel'
          ? { ...policy, kind, branches: [] }
          : { ...policy, kind, itemsInput: '', itemKey: '', body: newCanvasChild('') }
      return { ...base, edges: [], ...extension }
    }
  }
}

export function newCanvasChild(stageId: string) {
  return { stageId, workspace: { kind: 'current' } } as const
}

export function newCanvasDraft(
  projectId: string,
  draftId: string,
  releaseId: string,
  profile: string,
  starter?: { prompt: string },
  authoring?: WorkflowDraftAuthoring
) {
  const edge = { id: 'finish', on: 'accepted', to: { end: 'completed' } } satisfies PipelineEdge
  const draft = {
    projectId,
    draftId,
    releaseId,
    draftRevision: 1,
    compilerProfile: profile,
    operations: {},
    ...(authoring && { authoring }),
    plan: {
      $defs: {},
      inputSchema: emptySchema,
      outputSchema: emptySchema,
      outputs: {},
      workspaceIsolation: 'reuseRunWorkspace',
      completionPolicy: 'workflow_complete',
      entryStageId: starter ? 'model' : '',
      maxVisits: 1,
      stages: starter
        ? [
            {
              ...newCanvasStage('model', 'model'),
              prompt: starter.prompt,
              acceptance: { ownerGate: true },
              edges: [edge]
            }
          ]
        : []
    }
  }
  return encodePipelineJson(draft)
}

export function editCanvasPlan(canvas: CanvasDocument, update: PipelineJsonObject): string {
  return JSON.stringify({ ...canvas.document, plan: { ...canvas.plan, ...update } })
}

export function editCanvasStage(
  canvas: CanvasDocument,
  index: number,
  update: PipelineJsonObject | null
) {
  const stages = canvas.stages.slice()
  if (update) {
    stages[index] = { ...jsonObject(stages[index]), ...update }
  } else {
    const [removed] = stages.splice(index, 1)
    const { id, kind } = jsonObject(removed)
    if (
      kind === 'operation' &&
      typeof id === 'string' &&
      !stages.some((stage) => jsonObject(stage).id === id)
    ) {
      const document = { ...canvas.document }
      for (const field of ['operations', 'commands']) {
        const pins = document[field]
        if (pipelineJsonObject(pins) && Object.hasOwn(pins, id)) {
          const next = { ...pins }
          delete next[id]
          if (field === 'commands' && !Object.keys(next).length) {
            delete document[field]
          } else {
            document[field] = next
          }
        }
      }
      return editCanvasPlan({ ...canvas, document }, { stages })
    }
  }
  return editCanvasPlan(canvas, { stages })
}

export function canvasFallbackIndex(edges: readonly PipelineJson[], on: PipelineEdge['on']) {
  return edges.findIndex((value) => {
    const edge = jsonObject(value)
    return edge.on === on && !Object.hasOwn(edge, 'when')
  })
}

export function newCanvasEdge(
  id: string,
  edges: readonly PipelineJson[],
  outcome?: 'accepted' | 'failed' | 'conditional'
): { index: number; edge: PipelineJsonObject & { id: string } } {
  const accepted = canvasFallbackIndex(edges, 'accepted')
  const kind =
    outcome ??
    (accepted === -1
      ? 'accepted'
      : canvasFallbackIndex(edges, 'failed') === -1
        ? 'failed'
        : 'conditional')
  if (kind === 'accepted') {
    return {
      index: edges.length,
      edge: { id, on: 'accepted', to: { end: 'completed' } } satisfies PipelineEdge
    }
  }
  if (kind === 'failed') {
    return {
      index: edges.length,
      edge: { id, on: 'failed', to: { end: 'failed' } } satisfies PipelineEdge
    }
  }
  return {
    index: accepted,
    edge: {
      id,
      on: 'accepted',
      when: { op: 'present', key: '' },
      to: { end: 'completed' }
    } satisfies PipelineEdge
  }
}
