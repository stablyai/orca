import { NATIVE_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-compiler'
import { WORKFLOW_MIXED_PROFILE } from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import { installedWorkflowOperationDiscovery } from './workflow-operation-host'
import { readWorkflowAuthoringCommands } from './workflow-authoring-command-catalog'
import {
  PARALLEL_WORKFLOW_PROFILE,
  WORKFLOW_COMMAND_PROFILE,
  WORKFLOW_COMPOSITION_PROFILE
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import type { WorkflowTemplatePort } from './workflow-template-port'

export type WorkflowAuthoringHost = {
  readOperationConfig?: () => string | undefined
  parallel: boolean
  templates?: Pick<WorkflowTemplatePort, 'listReleases' | 'resolve'>
}

export const emptyAuthoringSchema = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false
} as const

export async function workflowAuthoringCatalog(
  projectId: string,
  model: { agent: string; id: string } | null,
  host: WorkflowAuthoringHost
) {
  const operationConfig = host.readOperationConfig?.()
  const [operations, commands] = await Promise.all([
    installedWorkflowOperationDiscovery(projectId, operationConfig),
    readWorkflowAuthoringCommands(projectId, host.templates)
  ])
  const profiles = [
    ...(model ? [NATIVE_WORKFLOW_PROFILE] : []),
    ...(commands.length ? [WORKFLOW_COMMAND_PROFILE, WORKFLOW_COMPOSITION_PROFILE] : []),
    ...(host.parallel && commands.length ? [PARALLEL_WORKFLOW_PROFILE] : []),
    ...(operations?.profiles.filter(({ id }) => id !== WORKFLOW_MIXED_PROFILE.id || model) ?? [])
  ]
  return {
    profiles,
    model,
    commands,
    operations:
      operations?.manifests.map(({ body, digest }) => ({
        pin: { id: body.id, revision: body.revision, digest },
        namespace: body.intent.namespace,
        description: `${body.intent.kind === 'read' ? 'Read' : 'Write'} ${body.intent.namespace}`,
        inputSchema: body.input.schema,
        resultSchema: body.result.schema,
        exports: body.export
      })) ?? []
  }
}

export type WorkflowAuthoringCatalog = Awaited<ReturnType<typeof workflowAuthoringCatalog>>
