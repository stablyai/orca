// Antigravity lifecycle predicates shared by normalization, prefetch and result discovery.
import {
  isSameAgentProcess,
  type AgentProcessIdentity
} from '../../../agent-status/process/agent-process-presence'
import { readFirstString } from '../../interactive-tool'
import type {
  AgentHookEventPayload,
  AntigravityChildWork,
  ToolSnapshot
} from '../../listener-event'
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

export function resolveAntigravityActiveRoot(
  state: HookListenerState,
  paneKey: string,
  options?: {
    bindingStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
    incomingProcess?: AgentProcessIdentity
  }
) {
  const status = (options?.bindingStatusByPaneKey ?? state.lastStatusByPaneKey).get(paneKey)
  const knownProcess = status?.agentPresence?.process
  const incomingProcess = options?.incomingProcess
  const replaced = status
    ? status.payload.agentType !== 'antigravity' ||
      status.agentPresence?.ended === true ||
      Boolean(knownProcess && incomingProcess && !isSameAgentProcess(knownProcess, incomingProcess))
    : options?.bindingStatusByPaneKey !== undefined && state.lastStatusByPaneKey.has(paneKey)
  const storedWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  const replacedStatus = replaced ? (status ?? null) : undefined
  const keepsFreshWork =
    replaced &&
    storedWork !== undefined &&
    storedWork.replacedStatus === replacedStatus &&
    (!storedWork.replacedProcess ||
      !incomingProcess ||
      isSameAgentProcess(storedWork.replacedProcess, incomingProcess))
  const existingWork = !replaced || keepsFreshWork ? storedWork : undefined
  const lastStatus = replaced ? undefined : status
  return {
    lastStatus,
    existingWork,
    knownRootId:
      (!existingWork?.subagentParentProvisional ? existingWork?.subagentParent : undefined) ??
      lastStatus?.providerSession?.id,
    replaced,
    clearChildWork: replaced && !keepsFreshWork,
    replacedStatus
  }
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

const MAX_OPEN_FEEDBACK_TOOLS = 32

export function isAntigravityFeedbackTool(toolName: string | undefined): boolean {
  return toolName === 'ask_question' || toolName === 'ask_permission'
}

/** Prefer an open ask_question over ask_permission so bypass-mode permission auto-approval cannot hide a question. */
export function activeAntigravityFeedbackTool(
  open: AntigravityChildWork['openFeedbackTools']
): ToolSnapshot | undefined {
  if (!open || open.size === 0) {
    return undefined
  }
  let chosen: { toolName: string; toolInput?: string } | undefined
  for (const entry of open.values()) {
    if (entry.toolName === 'ask_question' || chosen?.toolName !== 'ask_question') {
      chosen = entry
    }
  }
  return (
    chosen && {
      toolName: chosen.toolName,
      toolInput: chosen.toolInput,
      hasToolUpdate: true,
      hasToolInputField: true
    }
  )
}

function readAntigravityStepIdx(hookPayload: Record<string, unknown>): number | undefined {
  const stepIdx = hookPayload.stepIdx ?? hookPayload.step_idx
  return typeof stepIdx === 'number' ? stepIdx : undefined
}

function antigravityFeedbackCallKey(
  hookPayload: Record<string, unknown>,
  conversationId: string | undefined,
  toolName: string,
  toolCallId: string | undefined,
  stepIdx: number | undefined
): string {
  const callId =
    toolCallId ?? readFirstString(hookPayload, ['toolUseId', 'tool_use_id', 'callId', 'call_id'])
  if (callId) {
    return `${conversationId ?? ''}:id:${callId}`
  }
  if (stepIdx !== undefined) {
    return `${conversationId ?? ''}:step:${stepIdx}:${toolName}`
  }
  return `${conversationId ?? ''}:tool:${toolName}`
}

/** Track open ask_question/ask_permission calls so unrelated background PostToolUse cannot clear waiting. */
export function trackAntigravityFeedbackTool(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  conversationId: string | undefined,
  toolName: string | undefined,
  toolCallId: string | undefined,
  toolInput: string | undefined,
  hookPayload: Record<string, unknown>
): void {
  if (eventName === 'PreInvocation' || eventName === 'Stop') {
    delete state.antigravityChildWorkByPaneKey.get(paneKey)?.openFeedbackTools
    return
  }
  const stepIdx = readAntigravityStepIdx(hookPayload)
  // A later model step starting a new tool proves earlier synchronous feedback prompts already closed.
  if (eventName === 'PreToolUse' && stepIdx !== undefined) {
    const work = state.antigravityChildWorkByPaneKey.get(paneKey)
    const open = work?.openFeedbackTools
    if (open) {
      for (const [entryKey, entry] of open) {
        if (entry.stepIdx !== undefined && entry.stepIdx < stepIdx) {
          open.delete(entryKey)
        }
      }
      if (open.size === 0) {
        delete work.openFeedbackTools
      }
    }
  }
  if (!isAntigravityFeedbackTool(toolName) || !toolName) {
    return
  }
  const key = antigravityFeedbackCallKey(hookPayload, conversationId, toolName, toolCallId, stepIdx)
  if (eventName === 'PreToolUse') {
    let work = state.antigravityChildWorkByPaneKey.get(paneKey)
    if (!work) {
      work = {}
      state.antigravityChildWorkByPaneKey.set(paneKey, work)
    }
    const open = (work.openFeedbackTools ??= new Map())
    open.delete(key)
    open.set(key, {
      toolName,
      ...(stepIdx !== undefined ? { stepIdx } : {}),
      ...(toolInput !== undefined ? { toolInput } : {})
    })
    while (open.size > MAX_OPEN_FEEDBACK_TOOLS) {
      const oldest = open.keys().next().value
      if (oldest === undefined) {
        break
      }
      open.delete(oldest)
    }
    return
  }
  if (eventName === 'PostToolUse') {
    const work = state.antigravityChildWorkByPaneKey.get(paneKey)
    const open = work?.openFeedbackTools
    if (!open) {
      return
    }
    if (!open.delete(key)) {
      for (const [entryKey, entry] of open) {
        if (entry.toolName === toolName) {
          open.delete(entryKey)
          break
        }
      }
    }
    if (open.size === 0) {
      delete work.openFeedbackTools
    }
  }
}

/** agy sends a backgrounded run_command's PostToolUse only when the command ends; daemons are never expected to. */
export function trackAntigravityBackgroundCommand(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  conversationId: string | undefined,
  toolName: string | undefined,
  toolInputSource: unknown,
  hookPayload: Record<string, unknown>
): void {
  const stepIdx = readAntigravityStepIdx(hookPayload)
  if (
    toolName !== 'run_command' ||
    !conversationId ||
    stepIdx === undefined ||
    (eventName !== 'PreToolUse' && eventName !== 'PostToolUse')
  ) {
    return
  }
  const key = `${conversationId}:${stepIdx}`
  if (eventName === 'PostToolUse') {
    state.antigravityChildWorkByPaneKey.get(paneKey)?.commands?.delete(key)
    return
  }
  const args =
    typeof toolInputSource === 'object' && toolInputSource !== null ? toolInputSource : {}
  if ('IsDaemon' in args && args.IsDaemon === true) {
    return
  }
  let work = state.antigravityChildWorkByPaneKey.get(paneKey)
  if (!work) {
    work = {}
    state.antigravityChildWorkByPaneKey.set(paneKey, work)
  }
  work.commands = (work.commands ?? new Set()).add(key)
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
