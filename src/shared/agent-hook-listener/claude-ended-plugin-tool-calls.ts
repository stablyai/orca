import type { HookListenerState } from './listener-state'
import { isClaudePluginToolUseId } from './providers/claude/lifecycle/claude-tool-events'

/** The fields that tie a Claude PermissionRequest to the PreToolUse it is asking about. */
export type ClaudeToolRequestFields = {
  sessionId?: string
  toolAgentId?: string
  toolAgentType?: string
  toolName?: string
  toolInput?: string
}

/** Ended plugin call retained only for its non-empty session and (when reported) turn. */
export type ClaudeEndedPluginToolCall = ClaudeToolRequestFields & {
  sessionId: string
  promptId?: string
}

type EndedCallCandidate = ClaudeToolRequestFields & {
  kind: 'tool' | 'elicitation' | 'unidentified'
  toolUseId?: string
  promptId?: string
}

const MAX_ENDED_PLUGIN_TOOL_CALLS = 32

export function isToolResultBoundary(eventName: unknown): boolean {
  return (
    eventName === 'PostToolUse' ||
    eventName === 'PostToolUseFailure' ||
    eventName === 'PostToolBatch'
  )
}

/** PermissionRequest omits tool_use_id; it asks about a PreToolUse with the same owner, tool and input. */
export function claudePermissionNamesToolUse(
  toolUse: ClaudeToolRequestFields,
  permission: ClaudeToolRequestFields
): boolean {
  return (
    toolUse.sessionId === permission.sessionId &&
    toolUse.toolAgentId === permission.toolAgentId &&
    toolUse.toolAgentType === permission.toolAgentType &&
    toolUse.toolName !== undefined &&
    toolUse.toolName === permission.toolName &&
    toolUse.toolInput === permission.toolInput
  )
}

function matchesEndedPluginCall(
  call: ClaudeEndedPluginToolCall,
  fields: ClaudeToolRequestFields,
  promptId: string | undefined
): boolean {
  return (
    fields.sessionId !== undefined &&
    call.promptId === promptId &&
    claudePermissionNamesToolUse(call, fields)
  )
}

export function hasEndedPluginToolCallMatch(
  endedPluginCalls: readonly ClaudeEndedPluginToolCall[],
  fields: ClaudeToolRequestFields,
  promptId: string | undefined
): boolean {
  return endedPluginCalls.some((call) => matchesEndedPluginCall(call, fields, promptId))
}

export function recordEndedPluginToolCalls(
  state: HookListenerState,
  paneKey: string,
  removed: readonly EndedCallCandidate[]
): void {
  const pluginCalls = removed.filter(
    (entry): entry is EndedCallCandidate & { sessionId: string } =>
      entry.kind === 'tool' &&
      entry.sessionId !== undefined &&
      isClaudePluginToolUseId(entry.toolUseId)
  )
  if (pluginCalls.length === 0) {
    return
  }
  const existing = state.claudeEndedPluginToolCallsByPaneKey.get(paneKey) ?? []
  const next = [...existing]
  for (const call of pluginCalls) {
    const entry: ClaudeEndedPluginToolCall = {
      sessionId: call.sessionId,
      ...(call.promptId !== undefined ? { promptId: call.promptId } : {}),
      toolAgentId: call.toolAgentId,
      toolAgentType: call.toolAgentType,
      toolName: call.toolName,
      toolInput: call.toolInput
    }
    const duplicateIndex = next.findIndex((item) =>
      matchesEndedPluginCall(item, entry, entry.promptId)
    )
    if (duplicateIndex !== -1) {
      next.splice(duplicateIndex, 1)
    }
    next.push(entry)
  }
  state.claudeEndedPluginToolCallsByPaneKey.set(paneKey, next.slice(-MAX_ENDED_PLUGIN_TOOL_CALLS))
}

// Turn-less entries cannot separate a late plugin request from the next turn's lead request.
export function pruneEndedPluginToolCalls(
  state: HookListenerState,
  paneKey: string,
  shouldPrune: (entry: ClaudeEndedPluginToolCall) => boolean
): void {
  const existing = state.claudeEndedPluginToolCallsByPaneKey.get(paneKey)
  if (!existing) {
    return
  }
  const kept = existing.filter((entry) => !shouldPrune(entry))
  if (kept.length > 0) {
    state.claudeEndedPluginToolCallsByPaneKey.set(paneKey, kept)
  } else {
    state.claudeEndedPluginToolCallsByPaneKey.delete(paneKey)
  }
}
