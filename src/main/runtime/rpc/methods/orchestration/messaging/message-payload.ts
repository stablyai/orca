import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export function parseRemoteWorkerPayload(payload: string | undefined): Record<string, unknown> {
  if (!payload) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? // SAFETY: JSON is narrowed to a non-array object; its property values remain unknown.
        (parsed as Record<string, unknown>)
      : {}
  } catch {
    throw new OrchestrationError('invalid_argument', 'Message payload must be valid JSON.')
  }
}

export function readMessagePayload(payload: string | undefined): Record<string, unknown> {
  try {
    return parseRemoteWorkerPayload(payload)
  } catch {
    return {}
  }
}

export function parseMessageTaskId(payload: string | undefined): string | undefined {
  const { taskId } = readMessagePayload(payload)
  return typeof taskId === 'string' ? taskId : undefined
}

/** The payload with its taskId replaced; only called for a payload parseMessageTaskId read a taskId from. */
export function withMessageTaskId(payload: string | undefined, taskId: string): string | undefined {
  const parsed = parseRemoteWorkerPayload(payload)
  return JSON.stringify({ ...parsed, taskId })
}

export function isConversationReportOutcome(value: unknown): value is 'succeeded' | 'failed' {
  return value === 'succeeded' || value === 'failed'
}
