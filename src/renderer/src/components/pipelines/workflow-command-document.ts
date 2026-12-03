import {
  encodePipelineJson,
  type PipelineJsonObject
} from '../../../../shared/pipelines/v3/canonical-json'
import type { DataSchema } from '../../../../shared/pipelines/v3/data-schema'
import type {
  WorkflowComponentProposal,
  WorkflowDraftAuthoring,
  WorkflowCommandStarter
} from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import {
  workspaceCommandFixedOutput,
  type WorkflowCommandDefinition
} from '../../../../shared/pipelines/v3/workflow-command-definition'
import { AUTOMATIC_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-native-profile'
import {
  editCanvasPlan,
  jsonList,
  jsonObject,
  newCanvasChild,
  newCanvasDraft,
  newCanvasStage,
  type CanvasDocument
} from './workflow-canvas-document'

const emptySchema = { type: 'object', additionalProperties: false } satisfies DataSchema
const finish = { id: 'finish', on: 'accepted', to: { end: 'completed' } }

export function commandOutputSchema(result: WorkflowCommandDefinition['result']): DataSchema {
  return workspaceCommandFixedOutput(result) ?? emptySchema
}

export function newCommandDefinition(): WorkflowCommandDefinition {
  return {
    program: { path: '', sha256: '' },
    argv: [],
    cwd: '.',
    timeoutMs: 10_000,
    input: 'none',
    result: { kind: 'exit' }
  }
}

export function withCommandStarter(command: PipelineJsonObject, starter?: WorkflowCommandStarter) {
  if (!starter || starter.kind === 'command') {
    return command
  }
  const { draftScript: _draft, programHint: _hint, ...rest } = command
  const { script: _script, ...definition } = jsonObject(command.definition)
  const keepProgram = !starter.program || starter.program === command.programHint
  return {
    ...rest,
    ...(starter.program && { programHint: starter.program }),
    ...(starter.kind === 'script' && { draftScript: starter.text }),
    definition: {
      ...definition,
      program: keepProgram ? definition.program : { path: '', sha256: '' },
      ...(starter.kind === 'script' && { script: { path: '', sha256: '' } }),
      argv: starter.argv ?? definition.argv
    }
  }
}

function commandProposalPlan(
  canvas: CanvasDocument,
  { afterStageId, beforeStageId }: WorkflowComponentProposal
) {
  if (beforeStageId && beforeStageId === canvas.plan.entryStageId) {
    return { beforeStageId }
  }
  if (!afterStageId) {
    return beforeStageId ? undefined : {}
  }
  const index = canvas.stages.findIndex((stage) => jsonObject(stage).id === afterStageId)
  const predecessor = jsonObject(canvas.stages[index])
  const accepted = jsonList(predecessor.edges)
    .map(jsonObject)
    .filter(({ on }) => on === 'accepted')
  if (accepted.length === 1 && accepted[0].when === undefined) {
    return { index, transition: accepted[0] }
  }
  return undefined
}

export function canPlaceCommandProposal(
  canvas: CanvasDocument,
  proposal: WorkflowComponentProposal
) {
  return commandProposalPlan(canvas, proposal) !== undefined
}

export function newWorkflowProposalDraft(
  projectId: string,
  draftId: string,
  releaseId: string,
  authoring: WorkflowDraftAuthoring
) {
  return newCanvasDraft(
    projectId,
    draftId,
    releaseId,
    AUTOMATIC_WORKFLOW_PROFILE,
    undefined,
    authoring
  )
}

export function canAddCommandStage({ document, stages }: CanvasDocument) {
  return stages.length < 64 && Object.keys(jsonObject(document.operations)).length === 0
}

function isCompletedEdge(edge: PipelineJsonObject) {
  return edge.on === 'accepted' && !edge.when && jsonObject(edge.to).end === 'completed'
}

export function appendCanvasStage(
  canvas: CanvasDocument,
  stage: PipelineJsonObject,
  afterStageId?: string
) {
  const id = String(stage.id)
  const parentIndex = canvas.stages.findIndex((raw) => jsonObject(raw).id === afterStageId)
  const parent = jsonObject(canvas.stages[parentIndex])
  const leaf = stage.kind === 'model' || stage.kind === 'operation'
  if (
    leaf &&
    (parent.kind === 'parallel' || (parent.kind === 'foreach' && !jsonObject(parent.body).stageId))
  ) {
    const stages = canvas.stages.slice()
    const child = newCanvasChild(id)
    stages[parentIndex] = {
      ...parent,
      ...(parent.kind === 'parallel'
        ? { branches: [...jsonList(parent.branches), { ...child, key: id, inputKey: id }] }
        : { body: child })
    }
    stages.push({ ...stage, edges: [] })
    return { stages }
  }
  const terminals = canvas.stages.flatMap((raw, index) => {
    const candidate = jsonObject(raw)
    return jsonList(candidate.edges).flatMap((edge, edgeIndex) =>
      isCompletedEdge(jsonObject(edge)) ? [{ index, edgeIndex }] : []
    )
  })
  const selected = terminals.filter(
    ({ index }) => jsonObject(canvas.stages[index]).id === afterStageId
  )
  const link =
    selected.length === 1 ? selected[0] : terminals.length === 1 ? terminals[0] : undefined
  const stages = canvas.stages.slice()
  if (link) {
    const previous = jsonObject(stages[link.index])
    const edges = jsonList(previous.edges).slice()
    edges[link.edgeIndex] = { ...jsonObject(edges[link.edgeIndex]), to: { stageId: stage.id } }
    stages[link.index] = { ...previous, edges }
  }
  stages.push({ ...stage, edges: [{ ...finish, id: `${id.slice(0, 121)}-finish` }] })
  return {
    stages,
    maxVisits: Math.max(
      stages.length,
      typeof canvas.plan.maxVisits === 'number' ? canvas.plan.maxVisits : 0
    ),
    ...(!canvas.stages.length && { entryStageId: stage.id })
  }
}

export function mergeCommandSchemas(canvas: CanvasDocument, defs: Record<string, DataSchema>) {
  const current = jsonObject(canvas.plan.$defs)
  if (
    Object.keys(defs).some(
      (id) =>
        Object.hasOwn(current, id) &&
        encodePipelineJson(current[id]) !== encodePipelineJson(defs[id])
    )
  ) {
    return undefined
  }
  return { ...current, ...defs }
}

export function addCommandStage(
  canvas: CanvasDocument,
  id: string,
  proposal?: WorkflowComponentProposal,
  afterStageId?: string
) {
  const legacy = proposal?.implementation.kind === 'command'
  const definition = {
    ...newCommandDefinition(),
    ...(legacy && {
      input: 'stdin-json' as const,
      result: { kind: 'json' as const, maxBytes: 32_768 }
    }),
    ...proposal?.settings
  }
  const command = withCommandStarter({ kind: 'inline', definition }, proposal?.implementation)
  const stage = {
    ...newCanvasStage('operation', id),
    target: { namespace: 'workspace', selector: 'runWorkspace' },
    inputSchema: proposal?.inputSchema ?? emptySchema,
    outputSchema: proposal?.outputSchema ?? commandOutputSchema(definition.result)
  }
  const document = {
    ...canvas.document,
    compilerProfile: AUTOMATIC_WORKFLOW_PROFILE,
    commands: { ...jsonObject(canvas.document.commands), [id]: command }
  }
  const placement = proposal && commandProposalPlan(canvas, proposal)
  let plan = appendCanvasStage(canvas, stage, afterStageId)
  if (placement?.beforeStageId || placement?.transition) {
    const stages = canvas.stages.slice()
    if (placement.transition && placement.index !== undefined) {
      const previous = jsonObject(stages[placement.index])
      stages[placement.index] = {
        ...previous,
        edges: jsonList(previous.edges).map((edge) =>
          jsonObject(edge).id === placement.transition.id
            ? { ...jsonObject(edge), to: { stageId: id } }
            : edge
        )
      }
    }
    stages.push({
      ...stage,
      edges: [
        {
          ...finish,
          id: `${id.slice(0, 121)}-finish`,
          to: placement.transition?.to ?? { stageId: placement.beforeStageId ?? '' }
        }
      ]
    })
    plan = { ...plan, stages, ...(placement.beforeStageId && { entryStageId: id }) }
  }
  return editCanvasPlan(
    { ...canvas, document },
    {
      ...plan,
      ...(proposal && {
        $defs: mergeCommandSchemas(canvas, proposal.$defs) ?? jsonObject(canvas.plan.$defs)
      })
    }
  )
}

export function editCommandStage(
  canvas: CanvasDocument,
  index: number,
  stageId: string,
  command: PipelineJsonObject,
  update: PipelineJsonObject,
  plan: PipelineJsonObject = {}
) {
  const stages = canvas.stages.slice()
  stages[index] = { ...jsonObject(stages[index]), ...update }
  const commands = { ...jsonObject(canvas.document.commands), [stageId]: command }
  return editCanvasPlan(
    { ...canvas, document: { ...canvas.document, commands } },
    { ...plan, stages }
  )
}
