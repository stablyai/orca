import { isPlainRecord } from '#shared/validation/plain-record'

export type OpenCodePromptFailureQuery = {
  dbPath: string
  sessionId: string
  startedAt: number
  failedAt: number
}

export type OpenCodePromptFailure = {
  inputId: string
  type: string
  message: string
  status?: number
  resetsAt?: number
  responseType?: string
  responseMessage?: string
}

export type OpenCodePromptFailureResult = { failure: OpenCodePromptFailure | null }

function isBoundedString(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max
}

export function parseOpenCodePromptFailure(value: unknown): OpenCodePromptFailure | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { inputId, type, message, status, resetsAt, responseType, responseMessage } = value
  if (
    !isBoundedString(inputId, 1, 256) ||
    !isBoundedString(type, 1, 128) ||
    !isBoundedString(message, 1, 4096)
  ) {
    return null
  }
  let parsedStatus: number | undefined
  if (status !== undefined) {
    if (
      typeof status !== 'number' ||
      !Number.isSafeInteger(status) ||
      status < 100 ||
      status > 599
    ) {
      return null
    }
    parsedStatus = status
  }
  let parsedResetsAt: number | undefined
  if (resetsAt !== undefined) {
    if (typeof resetsAt !== 'number' || !Number.isSafeInteger(resetsAt) || resetsAt <= 0) {
      return null
    }
    parsedResetsAt = resetsAt
  }
  if (responseType !== undefined && !isBoundedString(responseType, 0, 128)) {
    return null
  }
  if (responseMessage !== undefined && !isBoundedString(responseMessage, 0, 4096)) {
    return null
  }
  return {
    inputId,
    type,
    message,
    ...(parsedStatus !== undefined ? { status: parsedStatus } : {}),
    ...(parsedResetsAt !== undefined ? { resetsAt: parsedResetsAt } : {}),
    ...(responseType !== undefined ? { responseType } : {}),
    ...(responseMessage !== undefined ? { responseMessage } : {})
  }
}

export function parseOpenCodePromptFailureResult(
  value: unknown
): OpenCodePromptFailureResult | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.failure === null) {
    return { failure: null }
  }
  const failure = parseOpenCodePromptFailure(value.failure)
  return failure ? { failure } : null
}

export function openCodePromptFailureUnavailable(): OpenCodePromptFailureResult {
  return { failure: null }
}
