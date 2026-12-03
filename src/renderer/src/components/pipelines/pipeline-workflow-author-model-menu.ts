import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { WorkflowAuthorConnection } from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import { callPipelineRpc } from './pipeline-api'

export async function readAuthorModels(
  projectId: string,
  runtimeId: string,
  agent: string,
  signal: AbortSignal,
  authorModels: { refresh?: true; selectedModel?: string }
) {
  const read = async (refresh?: true) => {
    signal.throwIfAborted()
    const result = await callPipelineRpc<{ author: WorkflowAuthorConnection }>(
      'pipeline.v3.template.discover',
      {
        projectId,
        expectedRuntimeId: runtimeId,
        authorAgent: agent,
        authorModels: { selectedModel: authorModels.selectedModel, refresh }
      }
    )
    signal.throwIfAborted()
    if (!result.author.available) {
      throw new Error(result.author.message)
    }
    if (result.runtimeId !== runtimeId || !result.author.catalog) {
      throw new Error('The selected runtime could not verify draft generation models.')
    }
    return { connectionId: result.author.connectionId, ...result.author.catalog }
  }
  let result = await read(authorModels.refresh)
  while (result.listingInProgress) {
    result = await read()
  }
  return result
}

export function authorError(cause: unknown) {
  if (cause instanceof RuntimeRpcCallError && cause.code === 'pipeline_workflow_authoring_failed') {
    const data = cause.response.error.data
    if (
      data &&
      typeof data === 'object' &&
      'diagnostics' in data &&
      Array.isArray(data.diagnostics)
    ) {
      const messages = data.diagnostics.flatMap((issue: unknown) =>
        issue &&
        typeof issue === 'object' &&
        'message' in issue &&
        typeof issue.message === 'string'
          ? [issue.message]
          : []
      )
      if (messages.length) {
        return messages.join('\n')
      }
    }
  }
  return cause instanceof Error ? cause.message : String(cause)
}
