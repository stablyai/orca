import { isAskUserQuestionTool } from '../agent-status/lifecycle/agent-question-answered-intent'
import type { ToolSnapshot } from './listener-event'
import { parseAgentHookJson } from './request-body'
import { readString, toolUpdate } from './tool-input-preview'
import { normalizeHookEventName } from './provider-event-names'
import { ellipsizeCodeUnits } from '../text/surrogate-safe-text-slice'
import { firstMarkdownHeading } from '../markdown/first-markdown-heading'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from '../agent-status/contracts/agent-status-field-normalization'

/** Clear failed-tool metadata so compact rows show the error instead of an in-flight tool. */
export function clearActiveToolFieldsUpdate(): ToolSnapshot {
  return toolUpdate(
    { toolName: undefined, toolInput: undefined, interactivePrompt: undefined },
    { hasToolInputField: true }
  )
}

/** Drop the hook envelope keys a plugin merges into event properties so the serialized prompt holds only the question structure. */
export function stripHookEnvelopeKeys(record: Record<string, unknown>): Record<string, unknown> {
  const { hook_event_name: _h, hookEventName: _he, ...rest } = record
  return rest
}

/** One-line description of a tool call for an approval card (Bash command, file path, else clipped JSON). */
export function summarizeApprovalInput(toolInput: unknown): string {
  if (toolInput && typeof toolInput === 'object') {
    const obj = toolInput as Record<string, unknown>
    const direct = obj.command ?? obj.file_path ?? obj.path ?? obj.url ?? obj.pattern
    if (typeof direct === 'string' && direct.length > 0) {
      return ellipsizeCodeUnits(direct, 200)
    }
  }
  try {
    const json = JSON.stringify(toolInput) ?? ''
    return ellipsizeCodeUnits(json, 200)
  } catch {
    return ''
  }
}

// Read before the summary clips the plan.
function approvalPlanTitle(toolName: string, toolInput: unknown): string | undefined {
  if (
    toolName !== 'ExitPlanMode' ||
    typeof toolInput !== 'object' ||
    toolInput === null ||
    !('plan' in toolInput) ||
    typeof toolInput.plan !== 'string'
  ) {
    return undefined
  }
  return normalizeOptionalField(
    firstMarkdownHeading(toolInput.plan),
    AGENT_STATUS_TOOL_INPUT_MAX_LENGTH
  )
}

/** Keep legacy AskUserQuestion {questions} shape; PermissionRequest approvals use {approval}, other events return undefined. */
export function deriveInteractivePrompt(
  toolName: string | undefined,
  toolInput: unknown,
  eventName?: unknown,
  approvalFacts?: { noAlways?: true }
): string | undefined {
  // Normalize provider casing; post-tool events must not recreate an answered card.
  const normalizedEventName = normalizeHookEventName(eventName)
  const isPostToolEvent =
    normalizedEventName === 'post_tool_use' || normalizedEventName === 'post_tool_use_failure'
  if (
    isAskUserQuestionTool(toolName) &&
    !isPostToolEvent &&
    toolInput !== undefined &&
    toolInput !== null
  ) {
    try {
      return JSON.stringify(toolInput)
    } catch {
      // Unserializable input must not throw on the hook hot path.
      return undefined
    }
  }
  if (eventName === 'PermissionRequest' && typeof toolName === 'string' && toolName.length > 0) {
    try {
      const planTitle = approvalPlanTitle(toolName, toolInput)
      return JSON.stringify({
        approval: {
          tool: toolName,
          summary: summarizeApprovalInput(toolInput),
          ...(planTitle ? { planTitle } : {}),
          ...approvalFacts
        }
      })
    } catch {
      return undefined
    }
  }
  return undefined
}

export function readFirstString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = readString(record, key)
    if (value) {
      return value
    }
  }
  return undefined
}

export function parseJsonObjectString(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined
  }
  try {
    const parsed = parseAgentHookJson(value)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export function extractToolResponseText(toolResponse: unknown): string | undefined {
  if (typeof toolResponse === 'string' && toolResponse.length > 0) {
    return toolResponse
  }
  if (typeof toolResponse !== 'object' || toolResponse === null) {
    return undefined
  }
  const record = toolResponse as Record<string, unknown>
  const directText = readFirstString(record, ['text_result_for_llm', 'textResultForLlm', 'text'])
  if (directText) {
    return directText
  }
  const content = record.content
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'object' && part !== null) {
        const text = (part as Record<string, unknown>).text
        if (typeof text === 'string' && text.trim().length > 0) {
          return text
        }
      }
    }
  }
  return undefined
}
