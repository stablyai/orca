import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { WORKFLOW_COMMANDS, type WorkflowCommand } from './pipeline-v3-workflow-commands'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readPipelineText } from './pipeline-input-json'
import {
  WorkflowDiscoveryParams,
  WorkflowDraftLoadParams,
  WorkflowDraftSaveParams,
  WorkflowGenerateParams,
  WorkflowPreviewParams,
  WorkflowRunParams,
  WorkflowRunStatusParams
} from '../../shared/rpc-contract/pipeline-v3-template-params'
import {
  PIPELINE_JSON_CODEC,
  PIPELINE_JSON_MAX_BYTES
} from '../../shared/pipelines/v3/canonical-json'

function revision(value: string): number {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new RuntimeClientError('invalid_argument', 'Expected an integer revision')
  }
  return Number(value)
}

async function commandParams(command: WorkflowCommand, ctx: HandlerContext) {
  const flag = (name: string) => getRequiredStringFlag(ctx.flags, name)
  const runtime = ctx.flags.has('runtime-id') ? { expectedRuntimeId: flag('runtime-id') } : {}
  if (command === 'discover') {
    return WorkflowDiscoveryParams.parse({
      ...runtime,
      ...(ctx.flags.has('project-id') ? { projectId: flag('project-id') } : {}),
      ...(ctx.flags.has('author-agent') ? { authorAgent: flag('author-agent') } : {})
    })
  }
  const scope = { projectId: flag('project-id'), ...runtime }
  const workspace = () => ({
    workspaceId: flag('workspace-id'),
    workspaceInstanceId: flag('instance-id')
  })
  const document = async () => ({
    codec: PIPELINE_JSON_CODEC,
    jsonText: await readPipelineText(ctx, PIPELINE_JSON_MAX_BYTES, true, true)
  })
  switch (command) {
    case 'save':
      return WorkflowDraftSaveParams.parse({
        ...scope,
        requestId: flag('request-id'),
        expectedRevision: revision(flag('expected-revision')),
        document: await document()
      })
    case 'load':
      return WorkflowDraftLoadParams.parse({ ...scope, draftId: flag('draft-id') })
    case 'generate':
      return WorkflowGenerateParams.parse({
        ...scope,
        draftId: flag('draft-id'),
        releaseId: flag('release-id'),
        description: flag('description'),
        author: {
          agent: flag('author-agent'),
          connectionId: flag('connection-id'),
          model: flag('model'),
          ...(ctx.flags.has('effort') ? { effort: flag('effort') } : {})
        }
      })
    case 'preview':
      return WorkflowPreviewParams.parse({
        ...scope,
        draftId: flag('draft-id'),
        expectedRevision: revision(flag('expected-revision')),
        ...(ctx.flags.has('workspace-id') || ctx.flags.has('instance-id')
          ? { workspace: workspace() }
          : {}),
        ...(ctx.flags.has('input-file') || ctx.flags.has('input-json')
          ? { inputs: await document() }
          : {})
      })
    case 'run':
      return WorkflowRunParams.parse({
        ...scope,
        ...workspace(),
        requestId: flag('request-id'),
        digest: flag('digest'),
        key: {
          schemaVersion: 3,
          projectId: scope.projectId,
          id: flag('release-id'),
          version: revision(flag('version'))
        },
        inputs: await document()
      })
    case 'status':
      return WorkflowRunStatusParams.parse({ ...scope, runId: flag('run-id') })
  }
}

export async function handlePipelineWorkflow(command: WorkflowCommand, ctx: HandlerContext) {
  if (ctx.flags.get('api-version') !== '3') {
    throw new RuntimeClientError('invalid_argument', 'This command requires --api-version 3')
  }
  const response = await ctx.client.call<unknown>(
    `pipeline.v3.${WORKFLOW_COMMANDS[command].method}`,
    await commandParams(command, ctx)
  )
  const result = response.result
  if (
    !result ||
    typeof result !== 'object' ||
    !('contractVersion' in result) ||
    result.contractVersion !== 3 ||
    (ctx.flags.has('runtime-id') &&
      response._meta.runtimeId !== getRequiredStringFlag(ctx.flags, 'runtime-id'))
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Workflow v3 capability is unavailable on this runtime'
    )
  }
  printResult(response, ctx.json, () =>
    (command === 'load' || command === 'generate') &&
    'jsonText' in result &&
    typeof result.jsonText === 'string'
      ? result.jsonText
      : JSON.stringify(result, null, 2)
  )
}

export const PIPELINE_V3_WORKFLOW_HANDLERS: Record<string, CommandHandler> = {
  'pipeline workflow discover': (ctx) => handlePipelineWorkflow('discover', ctx),
  'pipeline workflow save': (ctx) => handlePipelineWorkflow('save', ctx),
  'pipeline workflow load': (ctx) => handlePipelineWorkflow('load', ctx),
  'pipeline workflow generate': (ctx) => handlePipelineWorkflow('generate', ctx),
  'pipeline workflow preview': (ctx) => handlePipelineWorkflow('preview', ctx),
  'pipeline workflow run': (ctx) => handlePipelineWorkflow('run', ctx),
  'pipeline workflow status': (ctx) => handlePipelineWorkflow('status', ctx)
}
