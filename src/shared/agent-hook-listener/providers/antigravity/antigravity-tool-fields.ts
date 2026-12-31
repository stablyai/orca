import type { ToolSnapshot } from '../../listener-event'
import {
  deriveFallbackToolInputPreview,
  deriveToolInputPreview,
  readString,
  toolUpdate
} from '../../tool-input-preview'
import { readFirstString } from '../../interactive-tool'
import { readLastAssistantFromTranscript } from '../../transcript-lines'
import { prefetchedAntigravityStopReply } from './antigravity-transcript-prefetch-scope'
import { isAntigravityStopFailed, isAntigravityStopStillBusy } from './antigravity-event-rules'

export function readAntigravityToolCall(hookPayload: Record<string, unknown>): {
  toolName?: string
  callId?: string
  toolInputSource?: unknown
} {
  const toolCall = hookPayload.toolCall
  if (typeof toolCall !== 'object' || toolCall === null) {
    return {}
  }
  const record = toolCall as Record<string, unknown>
  return {
    toolName: readFirstString(record, ['name', 'toolName', 'tool_name']),
    callId: readFirstString(record, ['id', 'callId', 'call_id', 'toolCallId', 'tool_call_id']),
    toolInputSource: record.args
  }
}

export function extractAntigravityToolFields(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): ToolSnapshot {
  if (eventName === 'PreToolUse' || eventName === 'PostToolUse') {
    const toolCall = readAntigravityToolCall(hookPayload)
    const toolName = toolCall.toolName
    const toolInput =
      deriveToolInputPreview(toolName, toolCall.toolInputSource) ??
      deriveFallbackToolInputPreview(toolCall.toolInputSource)
    return toolUpdate(
      { toolName, toolInput },
      { hasToolInputField: toolCall.toolInputSource !== undefined }
    )
  }
  if (eventName === 'Stop') {
    if (isAntigravityStopStillBusy(hookPayload)) {
      return {}
    }
    const transcriptPath = hookPayload.transcriptPath ?? hookPayload.transcript_path
    const prefetchedReply = prefetchedAntigravityStopReply(transcriptPath)
    // A failed turn's last words are the error, not the progress update before it.
    const message =
      (isAntigravityStopFailed(hookPayload) ? readString(hookPayload, 'error') : undefined) ??
      readString(hookPayload, 'last_assistant_message') ??
      (prefetchedReply !== undefined
        ? prefetchedReply.reply
        : readLastAssistantFromTranscript(transcriptPath))
    if (message) {
      return { lastAssistantMessage: message }
    }
  }
  return {}
}
