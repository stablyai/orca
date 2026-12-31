import { isAskUserQuestionTool } from '../../../agent-status/lifecycle/agent-question-answered-intent'
import { readString } from '../../tool-input-preview'
import { type JsonRecord, record } from './codex-rollout-jsonl-format'

/** A blocking question from its PreToolUse until the rollout shows its call ended. */
export type CodexOpenQuestion = { callId: string; toolName: string; over: boolean }

// Codex's exec scripts run tools under ids the rollout never records.
const SCRIPT_CALL_ID_PREFIX = 'exec-'
const SCRIPT_REJECTION = 'Script error:\nrequest_user_input '

/** Codex sends no PostToolUse for a question it rejects, so only the rollout shows that call ended. */
export function readCodexOpenQuestion(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): CodexOpenQuestion | undefined {
  const toolName = readString(hookPayload, 'tool_name') ?? readString(hookPayload, 'name')
  const callId = readString(hookPayload, 'tool_use_id')
  return eventName === 'PreToolUse' && toolName && callId && isAskUserQuestionTool(toolName)
    ? { callId, toolName, over: false }
    : undefined
}

/** Adds the open question's own call records to a status line filter; other tool output stays undecoded. */
export function withCodexQuestionLines(
  isStatusLine: (line: string) => boolean,
  question: CodexOpenQuestion | undefined
): (line: string) => boolean {
  if (!question) {
    return isStatusLine
  }
  const marker = question.callId.startsWith(SCRIPT_CALL_ID_PREFIX)
    ? '"custom_tool_call'
    : question.callId
  return (line) => isStatusLine(line) || line.includes(marker)
}

/** The newest record wins: a later call can reuse an id, or be the script now asking. */
export function reconcileCodexOpenQuestion(
  question: CodexOpenQuestion | undefined,
  records: readonly JsonRecord[]
): void {
  if (!question) {
    return
  }
  const inScript = question.callId.startsWith(SCRIPT_CALL_ID_PREFIX)
  for (const item of records) {
    const payload = item.type === 'response_item' ? record(item.payload) : undefined
    if (inScript) {
      if (payload?.type === 'custom_tool_call') {
        question.over = false
      } else if (payload?.type === 'custom_tool_call_output' && isScriptRejection(payload.output)) {
        question.over = true
      }
    } else if (payload?.call_id === question.callId) {
      if (payload.type === 'function_call') {
        question.over = false
      } else if (payload.type === 'function_call_output') {
        question.over = true
      }
    }
  }
}

// A yielded or unrelated script's output proves nothing about the question, so only Codex's own rejection counts.
function isScriptRejection(output: unknown): boolean {
  return (
    Array.isArray(output) &&
    output.some((part) => {
      const text = record(part)?.text
      return typeof text === 'string' && text.startsWith(SCRIPT_REJECTION)
    })
  )
}
