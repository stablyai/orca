// Antigravity lifecycle predicates shared by normalization, prefetch and result discovery.
import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import type { AntigravityTranscriptOrigin } from './antigravity-transcript-prefetch-scope'

export const ANTIGRAVITY_TUI_CONVERSATION_EVENT = 'TuiConversationChanged'
const ANTIGRAVITY_CONVERSATION_UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export const isAntigravityConversationUuid = (value: string | undefined): value is string =>
  value !== undefined && ANTIGRAVITY_CONVERSATION_UUID.test(value)

/** Rejects non-root hooks and strips agy's desktop-shaped TUI transcript_path. */
export function resolveAntigravityPaneSession<T extends { key: string; id: string }>(
  eventName: unknown,
  origin: AntigravityTranscriptOrigin,
  providerSession: T
): T | { key: T['key']; id: string } | null {
  if (eventName === ANTIGRAVITY_TUI_CONVERSATION_EVENT) {
    return isAntigravityConversationUuid(providerSession.id)
      ? { key: providerSession.key, id: providerSession.id }
      : null
  }
  return origin === 'root' ? providerSession : null
}

export function resolveAntigravityKnownRootId(
  state: HookListenerState,
  paneKey: string
): string | undefined {
  const existingWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  const lastStatus = state.lastStatusByPaneKey.get(paneKey)
  return (
    (!existingWork?.subagentParentProvisional ? existingWork?.subagentParent : undefined) ??
    (lastStatus?.payload.agentType === 'antigravity' ? lastStatus.providerSession?.id : undefined)
  )
}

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

export function antigravityWaitKind(
  stateName: string,
  toolName: string | undefined
): 'approval' | 'question' | undefined {
  if (stateName !== 'waiting') {
    return undefined
  }
  return toolName === 'ask_permission'
    ? 'approval'
    : toolName === 'ask_question'
      ? 'question'
      : undefined
}

/** Recover subagentParent from a child hook on an open run; parent-only fallback stays provisional so an unknown-origin root Stop is not misclassified as child traffic. */
export function recoverAntigravityChildSubagentParent(
  work: AntigravityChildWork,
  hookPayload: Record<string, unknown>,
  knownRootId: string | undefined
): void {
  if (work.subagentParent && !work.subagentParentProvisional) {
    return
  }
  const authoritativeRoot =
    readFirstString(hookPayload, ['rootConversationId', 'root_conversation_id']) ?? knownRootId
  if (authoritativeRoot) {
    work.subagentParent = authoritativeRoot
    delete work.subagentParentProvisional
    return
  }
  if (!work.subagentParent) {
    const parentId = readFirstString(hookPayload, [
      'parentConversationId',
      'parent_conversation_id'
    ])
    if (parentId) {
      work.subagentParent = parentId
      work.subagentParentProvisional = true
    }
  }
}
