// Antigravity lifecycle predicates shared by normalization, prefetch and result discovery.
import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork } from '../../listener-event'
import type { AntigravityTranscriptOrigin } from './antigravity-transcript-prefetch-scope'

export function isAntigravityChildConversationHook(
  hookPayload: Record<string, unknown>,
  conversationId: string | undefined,
  knownRootId: string | undefined,
  existingWork: AntigravityChildWork | undefined,
  transcriptOrigin: AntigravityTranscriptOrigin
): boolean {
  const parentConversationId = readFirstString(hookPayload, [
    'parentConversationId',
    'parent_conversation_id'
  ])
  if (parentConversationId && parentConversationId !== conversationId) {
    return true
  }
  const rootConversationId = readFirstString(hookPayload, [
    'rootConversationId',
    'root_conversation_id'
  ])
  if (rootConversationId && conversationId && rootConversationId !== conversationId) {
    return true
  }
  if (conversationId && existingWork?.openSubagents?.has(conversationId)) {
    return true
  }
  if (knownRootId && conversationId && conversationId === knownRootId) {
    return false
  }
  if (transcriptOrigin === 'child') {
    return true
  }
  if (transcriptOrigin === 'root') {
    return false
  }
  return Boolean(
    knownRootId &&
    conversationId &&
    conversationId !== knownRootId &&
    !readFirstString(hookPayload, ['lastUserInput'])
  )
}

export function isAntigravityStopStillBusy(hookPayload: Record<string, unknown>): boolean {
  return hookPayload.fullyIdle === false || hookPayload.fully_idle === false
}

/** agy ends a turn on a provider error (quota, auth) with terminationReason ERROR; callers check idle. */
export function isAntigravityStopFailed(hookPayload: Record<string, unknown>): boolean {
  return (
    readFirstString(hookPayload, ['terminationReason', 'termination_reason'])?.toLowerCase() ===
    'error'
  )
}

export function isAntigravityStopCanceled(hookPayload: Record<string, unknown>): boolean {
  return (
    readFirstString(hookPayload, ['terminationReason', 'termination_reason'])?.toLowerCase() ===
    'user_canceled'
  )
}

export function isAntigravitySubagentTool(toolName: string | undefined): boolean {
  return (
    toolName === 'invoke_subagent' ||
    toolName === 'send_message' ||
    toolName === 'manage_subagents' ||
    toolName === 'swarm' ||
    toolName === 'swarm_wait' ||
    toolName === 'post_message' ||
    toolName === 'read_board' ||
    toolName === 'run_workflow'
  )
}

export function isAntigravitySwarmWaitTool(toolName: string | undefined): boolean {
  return toolName === 'swarm_wait'
}
