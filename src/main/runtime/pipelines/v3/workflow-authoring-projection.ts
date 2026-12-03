import * as z from 'zod'
import {
  decodePipelineJson,
  encodePipelineJson,
  PIPELINE_JSON_CODEC
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  WorkflowAuthoringError,
  WorkflowDraftAuthoring,
  type WorkflowAuthoringDiagnostic
} from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import {
  assertObjectSchema,
  createDataSchemaValidator
} from '../../../../shared/pipelines/v3/data-schema'
import {
  compileWorkflow,
  decodeWorkflowDraft,
  EMPTY_WORKFLOW_REGISTRY,
  NATIVE_WORKFLOW_PROFILE
} from '../../../../shared/pipelines/v3/workflow-compiler'
import {
  AUTOMATIC_WORKFLOW_PROFILE,
  automaticWorkflowProfile
} from '../../../../shared/pipelines/v3/workflow-native-profile'
import {
  WorkflowContractUnsupported,
  WorkflowManifestPin,
  WorkflowPlan,
  workflowId
} from '../../../../shared/pipelines/v3/workflow-contract'
import { isWorkflowMixedProfile } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import { isWorkflowParallelStage } from '../../../../shared/pipelines/v3/workflow-parallel-validation'
import { lowerWorkflowMixed } from './workflow-mixed-plan'
import { lowerWorkflowModel } from './workflow-model-plan'
import { lowerWorkflowOperation } from './workflow-operation-plan'
import { lowerWorkflowParallel } from './workflow-parallel-plan'
import { workflowOperationTemplatePorts } from './workflow-operation-host'
import type { WorkflowAuthoringCatalog } from './workflow-authoring-catalog'
import {
  isWorkflowCommandProfile,
  workflowCommandStage
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { resolveGeneratedCommands } from './workflow-authoring-command-catalog'
import type { WorkflowTemplatePort } from './workflow-template-port'

const GeneratedWorkflow = z.strictObject({
  authoring: WorkflowDraftAuthoring,
  workflow: z
    .strictObject({
      compilerProfile: z.string().min(1).max(128).nullish(),
      plan: WorkflowPlan,
      operations: z.record(workflowId, WorkflowManifestPin),
      commands: z.record(workflowId, workflowId).optional()
    })
    .nullable(),
  missing: z
    .array(
      z.strictObject({
        capability: z.string().min(1).max(120),
        description: z.string().min(1).max(500)
      })
    )
    .max(8)
})

function refuse(
  code: string,
  message: string,
  location?: Pick<WorkflowAuthoringDiagnostic, 'stageId' | 'proposalId' | 'path'>
): never {
  throw new WorkflowAuthoringError({ code, message, ...location })
}

function checkedReply(text: string) {
  try {
    const raw = decodePipelineJson(text)
    const reply = GeneratedWorkflow.parse(raw)
    if (encodePipelineJson(reply) !== encodePipelineJson(raw)) {
      refuse('invalid_response', 'The model response changed during JSON validation.')
    }
    return reply
  } catch (error) {
    if (error instanceof WorkflowAuthoringError) {
      throw error
    }
    const path = error instanceof z.ZodError ? error.issues[0]?.path.map(String) : undefined
    const field = path?.join('.').slice(0, 200)
    refuse(
      'invalid_response',
      field
        ? `The model returned an invalid workflow field at ${field}. Try generating the draft again.`
        : 'The model did not return valid workflow JSON. Try generating the draft again.',
      path && { path }
    )
  }
}

function proposalDiagnostics(
  { proposals }: z.infer<typeof WorkflowDraftAuthoring>,
  workflow: z.infer<typeof GeneratedWorkflow>['workflow']
) {
  const stageIds = new Set(workflow?.plan.stages.map(({ id }) => id))
  const earlier = new Set<string>()
  return proposals.map(
    ({
      id,
      afterStageId,
      beforeStageId,
      $defs,
      inputSchema,
      outputSchema,
      implementation,
      questions
    }) => {
      if (implementation.kind === 'command' && !questions?.length) {
        refuse(
          'invalid_response',
          `Proposal ${id} needs an argument vector, editable script, or a specific question about a missing prerequisite.`,
          { proposalId: id }
        )
      }
      if (
        stageIds.has(id) ||
        earlier.has(id) ||
        (afterStageId && !stageIds.has(afterStageId) && !earlier.has(afterStageId)) ||
        (beforeStageId && (afterStageId || beforeStageId !== workflow?.plan.entryStageId))
      ) {
        refuse(
          'invalid_proposal_reference',
          `Proposal ${id} must have a unique ID and can follow only a real stage or an earlier proposal, or precede the entry stage.`,
          { proposalId: id }
        )
      }
      earlier.add(id)
      const validate = createDataSchemaValidator($defs)
      try {
        Object.values($defs).forEach(validate)
        assertObjectSchema(inputSchema, $defs)
        assertObjectSchema(outputSchema, $defs)
        validate(inputSchema)
        validate(outputSchema)
      } catch (error) {
        refuse(
          'invalid_proposal_schema',
          `Proposal ${id} has invalid parameter or result schemas. ${workflowProblem(error)}`,
          { proposalId: id }
        )
      }
      return {
        code: 'component_requires_owner_preparation',
        message: `Review and prepare component ${id} before using it in a workflow.`,
        proposalId: id,
        ...(afterStageId ? { stageId: afterStageId } : {})
      }
    }
  )
}

function workflowProblem(error: unknown): string {
  return error instanceof Error && error.message.startsWith('pipeline_')
    ? error.message.slice(0, 300)
    : 'Review the workflow schema, bindings, and profile restrictions.'
}

function assertCatalogSteps(
  workflow: NonNullable<z.infer<typeof GeneratedWorkflow>['workflow']>,
  catalog: WorkflowAuthoringCatalog
) {
  for (const stage of workflow.plan.stages) {
    if (stage.kind === 'model') {
      const { agent, model } = stage.executor
      if (
        !catalog.model ||
        agent !== catalog.model.agent ||
        model.kind !== 'explicit' ||
        model.id !== catalog.model.id
      ) {
        refuse(
          'model_stage_unavailable',
          `Stage ${stage.id} must use the exact Chat model in the authoring catalog.`,
          { stageId: stage.id }
        )
      }
      continue
    }
    if (stage.kind === 'operation' && !workflowCommandStage(stage)) {
      const pin = Object.hasOwn(workflow.operations, stage.id)
        ? workflow.operations[stage.id]
        : undefined
      if (
        !pin ||
        !catalog.operations.some(
          ({ pin: known, namespace }) =>
            known.id === pin.id &&
            known.revision === pin.revision &&
            known.digest === pin.digest &&
            namespace === stage.target.namespace
        )
      ) {
        refuse(
          'operation_unavailable',
          `Stage ${stage.id} requires a registered operation with an exact catalog pin and target.`,
          { stageId: stage.id }
        )
      }
    }
  }
}

export async function projectWorkflowAuthoringReply(
  text: string,
  identity: { projectId: string; draftId: string; releaseId: string; description?: string },
  catalog: WorkflowAuthoringCatalog,
  operationConfig: string | undefined,
  templates?: Pick<WorkflowTemplatePort, 'resolve'>
) {
  const { workflow, authoring: proposed, missing } = checkedReply(text)
  const authoring = identity.description
    ? { ...proposed, sourceDescription: identity.description }
    : proposed
  const diagnostics = [
    ...missing.map(({ capability, description }) => ({
      code: 'capability_unavailable',
      message: `${capability}: ${description}`
    })),
    ...proposalDiagnostics(authoring, workflow)
  ]
  if (!workflow) {
    if (!diagnostics.length) {
      refuse('empty_response', 'The model returned neither a workflow nor a proposal or diagnosis.')
    }
    return { status: 'proposal' as const, authoring, diagnostics }
  }
  assertCatalogSteps(workflow, catalog)
  const compilerProfile =
    !workflow.compilerProfile || workflow.compilerProfile === AUTOMATIC_WORKFLOW_PROFILE
      ? automaticWorkflowProfile(workflow.plan).id
      : workflow.compilerProfile
  const profile = catalog.profiles.find(({ id }) => id === compilerProfile)
  if (!profile) {
    refuse(
      'profile_unavailable',
      `Workflow profile ${compilerProfile} is unavailable on this project host.`
    )
  }
  try {
    const { commands: commandIds, ...definition } = workflow
    const commands = await resolveGeneratedCommands(
      identity,
      { compilerProfile, commands: commandIds },
      catalog.commands,
      templates
    )
    const draft = decodeWorkflowDraft(
      encodePipelineJson({
        projectId: identity.projectId,
        draftId: identity.draftId,
        releaseId: identity.releaseId,
        draftRevision: 1,
        ...definition,
        compilerProfile,
        ...(commands && { commands: commands.references }),
        authoring
      })
    )
    const ports = workflowOperationTemplatePorts(() => operationConfig)
    const envelope = compileWorkflow(
      draft,
      1,
      profile,
      Object.keys(draft.operations).length ? ports.snapshot() : EMPTY_WORKFLOW_REGISTRY,
      ports.extensions,
      commands?.releases
    )
    const { plan, pins } = envelope.body
    const entry = plan.stages.find(({ id }) => id === plan.entryStageId)!
    if (isWorkflowMixedProfile(pins)) {
      lowerWorkflowMixed(envelope, 'admission')
    } else if (entry.kind === 'operation' && !isWorkflowCommandProfile(pins)) {
      lowerWorkflowOperation(envelope, 'admission')
    } else if (isWorkflowParallelStage(entry)) {
      lowerWorkflowParallel(envelope)
    } else if (entry.kind === 'model' && profile.id === NATIVE_WORKFLOW_PROFILE.id) {
      lowerWorkflowModel(envelope, 'admission')
    }
    return {
      status: 'draft' as const,
      draft,
      codec: PIPELINE_JSON_CODEC,
      jsonText: encodePipelineJson(draft),
      diagnostics
    }
  } catch (error) {
    if (error instanceof WorkflowAuthoringError) {
      throw error
    }
    if (error instanceof WorkflowContractUnsupported) {
      refuse(
        'composition_unsupported',
        `This workflow requires ${error.data.required}, which the selected profile cannot execute.`,
        { stageId: workflow.plan.entryStageId }
      )
    }
    refuse('invalid_workflow', workflowProblem(error))
  }
}
