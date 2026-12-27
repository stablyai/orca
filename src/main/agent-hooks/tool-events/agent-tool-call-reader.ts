import type { z } from 'zod'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { normalizeHookEventName } from '../../../shared/agent-hook-listener/provider-event-names'
import { parseAgentHookJson } from '../../../shared/agent-hook-listener/request-body'
import { readAntigravityToolCall } from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-tool-fields'
import {
  normalizeCopilotEventName,
  parseJsonArgs,
  readCopilotToolCall,
  resolveCopilotEventName
} from '../../../shared/agent-hook-listener/providers/copilot/copilot-tool-fields'
import type { agentToolAfterHookPayloadSchema } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  clearAgentToolCallInputs,
  rememberPendingToolInput,
  takePendingToolInput
} from './agent-tool-input-cache'

const BEFORE_EVENTS = new Set([
  'pre_tool_use',
  'before_tool',
  'pre_tool',
  'pre_tool_call',
  'before_shell_execution',
  // Cursor's beforeMCPExecution; the acronym folds into one word.
  'before_mcpexecution',
  'tool.call',
  // Pi emits both for one executed call; tool_call is the single before.
  'tool_call'
])
const AFTER_EVENTS = new Set([
  'post_tool_use',
  'post_tool_use_failure',
  'after_tool',
  'post_tool',
  'post_tool_call',
  'tool.result',
  'tool_execution_end'
])

/** The hook event status ingestion accepted; plugins see only calls from the pane's owner. */
export type AgentToolCallOwner = Pick<
  AgentHookEventPayload,
  'paneKey' | 'worktreeId' | 'hookEventName' | 'providerSession' | 'toolAgentId'
>

export type AgentToolCall = {
  phase: 'before' | 'after'
  payload: z.output<typeof agentToolAfterHookPayloadSchema>
}

type ToolFields = { tool?: string; input?: unknown; output?: unknown }

const PI_FAMILY_SOURCES = new Set<AgentHookSource>(['pi', 'omp', 'prime-agent'])
const FAILURE_OUTPUT_KEYS = ['error_message', 'errorMessage', 'error', 'message'] as const

let terminalForPaneKey: ((paneKey: string) => string | null) | null = null

/** Lets tool events name the terminal (`terminal.sendText`'s id) the agent runs in. */
export function setAgentToolHookTerminalResolver(
  resolve: ((paneKey: string) => string | null) | null
): void {
  terminalForPaneKey = resolve
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function firstString(source: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }
  return undefined
}

function firstValue(source: Record<string, unknown>, keys: readonly string[]): unknown {
  return keys.map((key) => source[key]).find((value) => value !== undefined)
}

// Failure hooks may carry the error instead of a response; a null response falls back to it too.
function withFailureOutput(
  eventName: string,
  hook: Record<string, unknown>,
  output: unknown
): unknown {
  return eventName === 'post_tool_use_failure'
    ? (output ?? firstValue(hook, FAILURE_OUTPUT_KEYS))
    : output
}

// Field names follow each provider's status parser (agent-hook-listener/providers/*-tool-fields).
function readToolFields(
  source: AgentHookSource,
  eventName: string,
  hook: Record<string, unknown>
): ToolFields {
  if (source === 'amp') {
    return {
      tool: firstString(hook, ['tool', 'toolName', 'name']),
      input: firstValue(hook, ['input', 'tool_input', 'arguments']),
      output: firstValue(hook, ['output', 'result', 'error'])
    }
  }
  if (source === 'copilot') {
    const call = readCopilotToolCall(hook)
    return {
      tool: firstString(hook, ['tool_name', 'toolName', 'name']) ?? call.toolName,
      input:
        firstValue(hook, ['tool_input', 'toolInput']) ??
        parseJsonArgs(hook.toolArgs) ??
        firstValue(hook, ['input']) ??
        parseJsonArgs(hook.arguments) ??
        call.toolInputSource,
      output: withFailureOutput(
        eventName,
        hook,
        firstValue(hook, ['tool_result', 'toolResult', 'tool_response', 'toolResponse'])
      )
    }
  }
  if (source === 'cursor' && eventName === 'before_shell_execution') {
    const command = firstString(hook, ['command'])
    return command ? { tool: 'Shell', input: { command } } : {}
  }
  if (source === 'cursor' && eventName === 'before_mcpexecution') {
    return {
      tool: firstString(hook, ['tool_name']) ?? 'MCP',
      input: firstValue(hook, ['tool_input', 'command', 'url'])
    }
  }
  if (source === 'antigravity') {
    const call = readAntigravityToolCall(hook)
    return {
      tool: call.toolName ?? firstString(hook, ['tool_name', 'toolName', 'tool']),
      input:
        call.toolInputSource !== undefined
          ? call.toolInputSource
          : firstValue(hook, ['tool_input', 'toolInput', 'input', 'args']),
      output: firstValue(hook, [
        'tool_response',
        'toolResponse',
        'tool_result',
        'toolResult',
        'tool_output',
        'output',
        'result',
        'error'
      ])
    }
  }
  if (source === 'hermes') {
    return {
      tool: firstString(hook, ['tool_name', 'name']),
      input: firstValue(hook, ['tool_input', 'args', 'input']),
      output: firstValue(hook, ['result', 'tool_response', 'output'])
    }
  }
  if (source === 'jcode') {
    const output = firstValue(hook, ['tool_response', 'toolResponse', 'tool_output', 'output'])
    return {
      tool: firstString(hook, ['tool_name', 'toolName', 'tool']),
      input: parseJsonArgs(firstValue(hook, ['tool_input', 'toolInput', 'input', 'args'])),
      output:
        output ??
        (eventName === 'post_tool' && hook.status === 'error'
          ? firstValue(hook, FAILURE_OUTPUT_KEYS)
          : undefined)
    }
  }
  if (PI_FAMILY_SOURCES.has(source)) {
    return {
      tool: firstString(hook, ['tool_name', 'toolName', 'tool']),
      input: firstValue(hook, ['tool_input', 'toolInput', 'input', 'args']),
      output: firstValue(hook, ['tool_response', 'toolResponse', 'tool_output', 'output', 'result'])
    }
  }
  return {
    tool: firstString(hook, ['tool_name', 'toolName', 'tool', 'name', 'tool_display_name']),
    input: firstValue(hook, ['tool_input', 'toolInput', 'input', 'args', 'arguments']),
    output: withFailureOutput(
      eventName,
      hook,
      firstValue(hook, ['tool_response', 'toolResponse', 'tool_output', 'toolOutput', 'output'])
    )
  }
}

export function readHookPayload(body: unknown): Record<string, unknown> | null {
  const rawPayload = record(body)?.payload
  try {
    return record(typeof rawPayload === 'string' ? parseAgentHookJson(rawPayload) : rawPayload)
  } catch {
    return null
  }
}

/** The tool call an accepted hook post reports, across agents' field names; null otherwise. */
export function readAgentToolCall(
  source: AgentHookSource,
  body: unknown,
  owner: AgentToolCallOwner
): AgentToolCall | null {
  const hook = readHookPayload(body)
  if (!hook) {
    return null
  }
  // Status ingestion already resolved the event; Copilot may only imply it from the payload.
  const eventName = normalizeHookEventName(
    source === 'copilot'
      ? normalizeCopilotEventName(resolveCopilotEventName(owner.hookEventName, hook))
      : owner.hookEventName
  )
  const isPiFamily = PI_FAMILY_SOURCES.has(source)
  if (isPiFamily && (eventName === 'agent_end' || eventName === 'session_start')) {
    clearAgentToolCallInputs(owner.paneKey)
    return null
  }
  const phase = BEFORE_EVENTS.has(eventName)
    ? 'before'
    : AFTER_EVENTS.has(eventName)
      ? 'after'
      : null
  const { tool, input, output } = readToolFields(source, eventName, hook)
  const antigravityToolCall = source === 'antigravity' ? record(hook.toolCall) : null
  const rawCallId =
    firstString(hook, [
      'tool_use_id',
      'toolUseId',
      'tool_call_id',
      'toolCallId',
      'call_id',
      'callId'
    ]) ??
    (antigravityToolCall
      ? firstString(antigravityToolCall, ['callId', 'call_id', 'toolCallId', 'tool_call_id', 'id'])
      : undefined)
  const callId =
    rawCallId && rawCallId.length > 256
      ? Buffer.from(rawCallId.slice(0, 256), 'utf8').toString('utf8')
      : rawCallId
  if (
    isPiFamily &&
    callId &&
    input !== undefined &&
    (eventName === 'tool_call' || eventName === 'tool_execution_start')
  ) {
    rememberPendingToolInput(owner.paneKey, callId, input)
  }
  if (!phase || !tool) {
    return null
  }
  const cachedPiInput =
    isPiFamily && eventName === 'tool_execution_end' && callId
      ? takePendingToolInput(owner.paneKey, callId)
      : undefined
  const resolvedInput = input !== undefined ? input : cachedPiInput
  const terminalId = terminalForPaneKey?.(owner.paneKey) ?? undefined
  return {
    phase,
    payload: {
      agent: source,
      workspaceId: owner.worktreeId ?? null,
      ...(terminalId ? { terminalId } : {}),
      tool: tool.slice(0, 256),
      input: resolvedInput ?? null,
      ...(callId ? { callId } : {}),
      ...(phase === 'after' && output !== undefined ? { output } : {})
    }
  }
}
