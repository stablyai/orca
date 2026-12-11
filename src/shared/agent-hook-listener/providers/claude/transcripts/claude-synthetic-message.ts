import { isRecord } from '../../../../agent-status/child-work/agent-status-child-work-value-guards'

export const CLAUDE_SYNTHETIC_MODEL = '<synthetic>'

/** Top-level fields inspected on `<synthetic>` assistant rows; presence-only fields avoid parsing large payloads. */
export const CLAUDE_SYNTHETIC_PRESENCE_FIELDS: ReadonlySet<string> = new Set([
  'local_command_source',
  'local_command_run',
  'commandRun'
])

export const CLAUDE_SYNTHETIC_METADATA_FIELDS: ReadonlySet<string> = new Set([
  'subtype',
  'isApiErrorMessage',
  'is_api_error_message',
  'error',
  'apiError',
  'api_error',
  'apiErrorStatus',
  'api_error_status',
  'closesQuietTurn',
  ...CLAUDE_SYNTHETIC_PRESENCE_FIELDS
])

const CLAUDE_SYNTHETIC_NO_RESPONSE_TEXT = 'No response requested.'
const USAGE_TOKEN_KEYS = [
  'input_tokens',
  'cache_creation_input_tokens',
  'cache_read_input_tokens',
  'output_tokens'
] as const

function hasErrorValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false && value !== ''
}

/** An assistant row Claude wrote to report an auth or API failure rather than a completed reply. */
export function isClaudeTranscriptErrorRow(row: Record<string, unknown>): boolean {
  return (
    row.isApiErrorMessage === true ||
    row.is_api_error_message === true ||
    hasErrorValue(row.error) ||
    hasErrorValue(row.apiError) ||
    hasErrorValue(row.api_error) ||
    (row.apiErrorStatus !== undefined && row.apiErrorStatus !== null) ||
    (row.api_error_status !== undefined && row.api_error_status !== null)
  )
}

function hasZeroOrAbsentUsage(usage: unknown): boolean {
  if (usage === undefined || usage === null) {
    return true
  }
  if (!isRecord(usage)) {
    return false
  }
  return USAGE_TOKEN_KEYS.every((key) => {
    const value = usage[key]
    return value === undefined || value === null || value === 0
  })
}

function isSyntheticRepairStop(message: Record<string, unknown>): boolean {
  const { stop_reason: stopReason, stop_sequence: stopSequence } = message
  const validStopReason =
    stopReason === undefined ||
    stopReason === null ||
    stopReason === 'stop_sequence' ||
    stopReason === 'end_turn'
  const validStopSequence =
    stopSequence === undefined || stopSequence === null || stopSequence === ''
  return validStopReason && validStopSequence
}

function isSyntheticRepairText(frame: Record<string, unknown>, text: string): boolean {
  return (
    text === CLAUDE_SYNTHETIC_NO_RESPONSE_TEXT || (frame.closesQuietTurn === true && text === '')
  )
}

function isLocalCommandSyntheticRow(frame: Record<string, unknown>): boolean {
  return (
    frame.subtype === 'local_command' ||
    (frame.local_command_source !== undefined && frame.local_command_source !== null) ||
    (frame.local_command_run !== undefined && frame.local_command_run !== null) ||
    (frame.commandRun !== undefined && frame.commandRun !== null)
  )
}

/** Resume repair and quiet-turn close text is not conversation; semantic siblings still take their normal paths. */
export function claudeMessageWithoutSyntheticText(
  frame: Record<string, unknown>
): Record<string, unknown> | null {
  if (frame.type !== 'assistant') {
    return frame
  }
  const message = isRecord(frame.message) ? frame.message : null
  if (
    !message ||
    message.role !== 'assistant' ||
    message.model !== CLAUDE_SYNTHETIC_MODEL ||
    !isSyntheticRepairStop(message) ||
    isClaudeTranscriptErrorRow(frame) ||
    isLocalCommandSyntheticRow(frame) ||
    !hasZeroOrAbsentUsage(message.usage)
  ) {
    return frame
  }
  const content = message.content
  if (typeof content === 'string') {
    return isSyntheticRepairText(frame, content.trim()) ? null : frame
  }
  if (!Array.isArray(content)) {
    return frame
  }
  let text = ''
  let hasTextBlock = false
  for (const part of content) {
    if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
      text = hasTextBlock ? `${text}\n${part.text}` : part.text
      hasTextBlock = true
    }
  }
  if (!hasTextBlock || !isSyntheticRepairText(frame, text.trim())) {
    return frame
  }
  const remaining = content.filter((part) => !(isRecord(part) && part.type === 'text'))
  return remaining.length ? { ...frame, message: { ...message, content: remaining } } : null
}
