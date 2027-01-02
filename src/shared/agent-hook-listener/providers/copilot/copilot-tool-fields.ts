import type { ToolSnapshot } from '../../listener-event'
import {
  deriveToolInputPreview,
  hasAnyOwnField,
  readString,
  toolUpdate
} from '../../tool-input-preview'
import {
  clearActiveToolFieldsUpdate,
  extractToolResponseText,
  parseJsonObjectString,
  readFirstString
} from '../../interactive-tool'
import { readLastAssistantFromTranscript } from '../../transcript-lines'
import { isPlainRecord } from '../../../validation/plain-record'

export function normalizeCopilotEventName(eventName: unknown): unknown {
  if (typeof eventName !== 'string') {
    return eventName
  }
  const eventMap: Record<string, string> = {
    sessionStart: 'SessionStart',
    sessionEnd: 'SessionEnd',
    userPromptSubmitted: 'UserPromptSubmit',
    userPromptSubmit: 'UserPromptSubmit',
    preToolUse: 'PreToolUse',
    postToolUse: 'PostToolUse',
    postToolUseFailure: 'PostToolUseFailure',
    subagentStart: 'SubagentStart',
    subagentStop: 'SubagentStop',
    preCompact: 'PreCompact',
    agentStop: 'Stop',
    stop: 'Stop',
    errorOccurred: 'ErrorOccurred',
    permissionRequest: 'PermissionRequest',
    notification: 'Notification'
  }
  return eventMap[eventName] ?? eventName
}

export function resolveCopilotEventName(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): unknown {
  const explicit =
    eventName ??
    readFirstString(hookPayload, ['hook_event_name', 'hookEventName', 'hook_type', 'hookType'])
  if (explicit) {
    return explicit
  }
  if (readFirstString(hookPayload, ['initial_prompt', 'initialPrompt'])) {
    return 'SessionStart'
  }
  if (readString(hookPayload, 'prompt')) {
    return 'UserPromptSubmit'
  }
  if (readFirstString(hookPayload, ['notification_type', 'notificationType'])) {
    return 'Notification'
  }
  if (
    readFirstString(hookPayload, ['transcript_path', 'transcriptPath', 'stop_reason', 'stopReason'])
  ) {
    return 'Stop'
  }
  if (hookPayload.error || readFirstString(hookPayload, ['error_context', 'errorContext'])) {
    return 'ErrorOccurred'
  }
  if (
    Array.isArray(hookPayload.toolCalls) ||
    readFirstString(hookPayload, ['tool_name', 'toolName', 'name'])
  ) {
    if (
      hookPayload.tool_result ||
      hookPayload.toolResult ||
      hookPayload.tool_response ||
      hookPayload.toolResponse
    ) {
      return 'PostToolUse'
    }
    return 'PreToolUse'
  }
  return eventName
}

export function parseJsonArgs(value: unknown): unknown {
  return parseJsonObjectString(value) ?? value
}

export function readCopilotToolCall(hookPayload: Record<string, unknown>): {
  toolName?: string
  toolInputSource?: unknown
} {
  const toolCalls = hookPayload.toolCalls
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return {}
  }
  const first = toolCalls[0]
  if (typeof first !== 'object' || first === null) {
    return {}
  }
  const record = first as Record<string, unknown>
  return {
    toolName: readFirstString(record, ['name', 'toolName', 'tool_name']),
    toolInputSource: parseJsonArgs(record.args) ?? parseJsonArgs(record.arguments)
  }
}

export function isAskUserTool(toolName: string | undefined): boolean {
  return toolName?.replaceAll(/[^a-z0-9]/gi, '').toLowerCase() === 'askuser'
}

function readToolCallFields(hookPayload: Record<string, unknown>): ToolSnapshot {
  const copilotToolCall = readCopilotToolCall(hookPayload)
  const toolName =
    readFirstString(hookPayload, ['tool_name', 'toolName', 'name']) ?? copilotToolCall.toolName
  const toolInput =
    deriveToolInputPreview(toolName, hookPayload.tool_input) ??
    deriveToolInputPreview(toolName, hookPayload.toolInput) ??
    deriveToolInputPreview(toolName, parseJsonArgs(hookPayload.toolArgs)) ??
    deriveToolInputPreview(toolName, hookPayload.input) ??
    deriveToolInputPreview(toolName, parseJsonArgs(hookPayload.arguments)) ??
    deriveToolInputPreview(toolName, copilotToolCall.toolInputSource)
  const hasToolInputField =
    hasAnyOwnField(hookPayload, ['tool_input', 'toolInput', 'toolArgs', 'input', 'arguments']) ||
    copilotToolCall.toolInputSource !== undefined
  const update = toolUpdate({ toolName, toolInput }, { hasToolInputField })
  // A question is what the agent last said.
  return isAskUserTool(toolName) && toolInput
    ? { ...update, lastAssistantMessage: toolInput }
    : update
}

function readToolResponseText(hookPayload: Record<string, unknown>): string | undefined {
  return (
    extractToolResponseText(hookPayload.tool_result) ??
    extractToolResponseText(hookPayload.toolResult) ??
    extractToolResponseText(hookPayload.tool_response) ??
    extractToolResponseText(hookPayload.toolResponse)
  )
}

function readErrorText(hookPayload: Record<string, unknown>): string | undefined {
  return (
    readToolResponseText(hookPayload) ??
    readFirstString(hookPayload, ['error_message', 'errorMessage', 'error']) ??
    (isPlainRecord(hookPayload.error) ? readString(hookPayload.error, 'message') : undefined) ??
    readString(hookPayload, 'message')
  )
}

function withToolOutput(update: ToolSnapshot, text: string | undefined): ToolSnapshot {
  return text
    ? { ...update, lastAssistantMessage: text, lastAssistantMessageIsToolOutput: true }
    : update
}

function readNotificationMessage(hookPayload: Record<string, unknown>): string | undefined {
  const type = readFirstString(hookPayload, ['notification_type', 'notificationType'])
  return type === 'permission_prompt' || type === 'elicitation_dialog'
    ? readFirstString(hookPayload, ['message', 'body', 'text', 'title'])
    : undefined
}

function readFinalReply(hookPayload: Record<string, unknown>): string | undefined {
  return (
    readFirstString(hookPayload, ['last_assistant_message', 'lastAssistantMessage', 'message']) ||
    readLastAssistantFromTranscript(
      hookPayload.transcript_path ?? hookPayload.transcriptPath,
      'copilot'
    )
  )
}

export function extractCopilotToolFields(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): ToolSnapshot {
  switch (eventName) {
    case 'PreToolUse':
    case 'PermissionRequest':
      return readToolCallFields(hookPayload)
    case 'PostToolUse':
      return withToolOutput(readToolCallFields(hookPayload), readToolResponseText(hookPayload))
    case 'PostToolUseFailure':
    case 'ErrorOccurred':
      return withToolOutput(clearActiveToolFieldsUpdate(), readErrorText(hookPayload))
    case 'Notification': {
      const message = readNotificationMessage(hookPayload)
      return message ? { lastAssistantMessage: message } : {}
    }
    case 'Stop': {
      const reply = readFinalReply(hookPayload)
      return reply ? { lastAssistantMessage: reply } : { clearLastAssistantMessage: true }
    }
    default:
      return {}
  }
}
