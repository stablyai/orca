import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { extractPrefixedTokenLinks } from './prefixed-token-links'

type ParsedOrchestrationTaskLink = {
  taskId: string
  startIndex: number
  endIndex: number
}

export const ORCHESTRATION_TASK_PREFIX = 'task_'

const MAX_ORCHESTRATION_TASK_TOKEN_LENGTH = 128

export function extractOrchestrationTaskLinks(lineText: string): ParsedOrchestrationTaskLink[] {
  return extractPrefixedTokenLinks(
    lineText,
    ORCHESTRATION_TASK_PREFIX,
    MAX_ORCHESTRATION_TASK_TOKEN_LENGTH - ORCHESTRATION_TASK_PREFIX.length
  ).map(({ token, startIndex, endIndex }) => ({ taskId: token, startIndex, endIndex }))
}

export async function focusRuntimeOrchestrationTask(
  taskId: string,
  runtimeEnvironmentId: string | null,
  focusRendererTerminal?: (handle: string) => boolean
): Promise<void> {
  const environmentId = runtimeEnvironmentId?.trim()
  const target = environmentId
    ? ({ kind: 'environment', environmentId } as const)
    : ({ kind: 'local' } as const)
  const result = await callRuntimeRpc(target, 'orchestration.dispatchShow', { task: taskId })
  const terminal = result.dispatch?.assignee_handle?.trim()
  if (!terminal) {
    throw new Error(`No dispatched terminal for orchestration task ${taskId}`)
  }
  if (focusRendererTerminal?.(terminal)) {
    return
  }
  // Task IDs belong to orchestration DB; terminal.focus owns local/SSH app navigation.
  await callRuntimeRpc(target, 'terminal.focus', { terminal, navigation: 'host' })
}
