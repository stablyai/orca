import { OrchestrationError } from '../../../../orchestration/orchestration-error'

function parseJsonObject(payload: string): Record<string, unknown> | undefined {
  const parsed: unknown = JSON.parse(payload)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? // SAFETY: JSON is narrowed to a non-array object; its property values remain unknown.
      (parsed as Record<string, unknown>)
    : undefined
}

export function parseRemoteWorkerPayload(payload: string | undefined): Record<string, unknown> {
  if (!payload) {
    return {}
  }
  try {
    return parseJsonObject(payload) ?? {}
  } catch {
    throw new OrchestrationError('invalid_argument', 'Message payload must be valid JSON.')
  }
}

/** Workers write stored payloads, so anything but a JSON object reads as {} and calls onInvalid. */
export function parseObjectPayload(
  payload: string | null,
  onInvalid: () => void = () => {}
): Record<string, unknown> {
  if (!payload) {
    return {}
  }
  let parsed: Record<string, unknown> | undefined
  try {
    parsed = parseJsonObject(payload)
  } catch {
    parsed = undefined
  }
  if (!parsed) {
    onInvalid()
  }
  return parsed ?? {}
}

export function parseMessageTaskId(payload: string | undefined): string | undefined {
  if (!payload) {
    return undefined
  }
  try {
    const taskId = parseJsonObject(payload)?.taskId
    return typeof taskId === 'string' ? taskId : undefined
  } catch {
    return undefined
  }
}

export function isConversationReportOutcome(value: unknown): value is 'succeeded' | 'failed' {
  return value === 'succeeded' || value === 'failed'
}
