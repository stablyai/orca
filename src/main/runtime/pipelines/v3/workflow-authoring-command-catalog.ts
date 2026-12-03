import type { z } from 'zod'
import { WorkflowAuthoringError } from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import {
  workflowCommandStage,
  PARALLEL_WORKFLOW_PROFILE,
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import type {
  WorkflowCommandReleases,
  WorkflowEnvelope,
  WorkflowPublishedCommand
} from '../../../../shared/pipelines/v3/workflow-contract'
import { supportsWorkspaceCommandHost } from './workflow-command-process'
import type { WorkflowTemplatePort } from './workflow-template-port'

export async function readWorkflowAuthoringCommands(
  projectId: string,
  templates: Pick<WorkflowTemplatePort, 'listReleases' | 'resolve'> | undefined
) {
  if (!templates || !supportsWorkspaceCommandHost()) {
    return []
  }
  const { releases } = await templates.listReleases(projectId)
  const scoped = releases
    .filter(({ key, commandStageIds }) => key.projectId === projectId && commandStageIds?.length)
    .slice(0, 8)
  const catalog: {
    id: string
    reference: z.infer<typeof WorkflowPublishedCommand>
    $defs: WorkflowEnvelope['body']['plan']['$defs']
    inputSchema: WorkflowEnvelope['body']['plan']['inputSchema']
    outputSchema: WorkflowEnvelope['body']['plan']['outputSchema']
  }[] = []
  for (const { key, digest } of scoped) {
    const { body } = await templates.resolve({ key, digest })
    for (const stage of body.plan.stages) {
      if (workflowCommandStage(stage) && Object.hasOwn(body.commands ?? {}, stage.id)) {
        catalog.push({
          id: `command-${catalog.length + 1}`,
          reference: { kind: 'published', key, digest, stageId: stage.id },
          $defs: body.plan.$defs,
          inputSchema: stage.inputSchema,
          outputSchema: stage.outputSchema
        })
      }
    }
  }
  return catalog
}

export async function resolveGeneratedCommands(
  identity: { projectId: string },
  workflow: {
    compilerProfile: string
    commands?: Record<string, string>
  },
  catalog: Awaited<ReturnType<typeof readWorkflowAuthoringCommands>>,
  templates: Pick<WorkflowTemplatePort, 'resolve'> | undefined
) {
  if (!workflow.commands) {
    return undefined
  }
  const entries = Object.entries(workflow.commands)
  const profile = workflow.compilerProfile
  if (
    !templates ||
    ![
      WORKFLOW_COMMAND_PROFILE.id,
      WORKFLOW_COMPOSITION_PROFILE.id,
      PARALLEL_WORKFLOW_PROFILE.id
    ].includes(profile) ||
    !entries.length
  ) {
    throw new WorkflowAuthoringError({
      code: 'command_pin_invalid',
      message: 'Use exact published Commands with a compatible workflow profile.'
    })
  }
  const resolved = await Promise.all(
    entries.map(async ([stageId, commandId]) => {
      const reference = catalog.find(({ id }) => id === commandId)?.reference
      if (!reference || reference.key.projectId !== identity.projectId) {
        throw unavailableCommand(stageId)
      }
      const { body } = await templates.resolve(reference)
      if (!body.commands || !Object.hasOwn(body.commands, reference.stageId)) {
        throw unavailableCommand(stageId)
      }
      const { definition } = body.commands[reference.stageId]
      return { stageId, definition, reference }
    })
  )
  return {
    references: Object.fromEntries(resolved.map(({ stageId, reference }) => [stageId, reference])),
    releases: Object.fromEntries(
      resolved.map(({ stageId, definition, reference }) => [stageId, { definition, reference }])
    ) satisfies WorkflowCommandReleases
  }
}

function unavailableCommand(stageId: string) {
  return new WorkflowAuthoringError({
    code: 'command_reference_unavailable',
    stageId,
    message: `Stage ${stageId} requires an exact published Command from this project’s catalog.`
  })
}
