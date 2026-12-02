import { classifyProviderHttpFailure } from '../../../../shared/bots/bot-provider-errors'
import { claudeRecord, claudeText } from './claude-structured-item-translation'

const API_ERROR_PREFIX = /API Error:\s*(\d{3})\s*([\s\S]*)/i
const REQUEST_ID_PATTERN = /\b(req_[A-Za-z0-9_-]{4,})\b/

function extractAssistantText(message: Record<string, unknown>): string {
  const content = claudeRecord(message.message)?.content
  if (!Array.isArray(content)) {
    return ''
  }
  return content
    .flatMap((part) => {
      const value = claudeRecord(part)
      return value?.type === 'text' && typeof value.text === 'string' ? [value.text] : []
    })
    .join('\n')
}

function extractRawFailureText(message: Record<string, unknown>): string {
  if (message.type === 'assistant') {
    return extractAssistantText(message)
  }
  const result = claudeText(message.result)?.trim()
  if (result) {
    return result
  }
  if (Array.isArray(message.errors)) {
    return message.errors
      .flatMap((entry) => {
        const text = claudeText(entry)?.trim()
        return text ? [text] : []
      })
      .join('\n')
  }
  return claudeText(message.error) ?? ''
}

function inferHttpStatus(message: Record<string, unknown>, rawText: string): number | null {
  if (typeof message.api_error_status === 'number' && message.api_error_status >= 400) {
    return message.api_error_status
  }
  if (typeof message.error_status === 'number' && message.error_status >= 400) {
    return message.error_status
  }
  const prefixMatch = API_ERROR_PREFIX.exec(rawText)
  if (prefixMatch) {
    const parsed = Number(prefixMatch[1])
    if (Number.isInteger(parsed) && parsed >= 400) {
      return parsed
    }
  }
  const errorTag = claudeText(message.error) ?? claudeText(message.api_error)
  if (errorTag === 'authentication_failed') {
    return 401
  }
  if (errorTag === 'billing_error') {
    return 402
  }
  if (errorTag === 'rate_limit') {
    return 429
  }
  if (errorTag === 'model_not_found') {
    return 404
  }
  return null
}

function extractBodyAndRequestId(
  message: Record<string, unknown>,
  rawText: string
): { body: string; requestId: string | null } {
  const prefixMatch = API_ERROR_PREFIX.exec(rawText)
  const candidateBody = (prefixMatch?.[2] ?? rawText).trim()
  const jsonStart = candidateBody.indexOf('{')
  const body = jsonStart !== -1 ? candidateBody.slice(jsonStart) : candidateBody

  let requestId = claudeText(message.request_id) ?? claudeText(message.requestId) ?? null
  if (!requestId && jsonStart !== -1) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>
        requestId =
          claudeText(record.request_id) ??
          claudeText(claudeRecord(record.error)?.request_id) ??
          null
      }
    } catch {
      // Fall through to regex extraction below
    }
  }
  if (!requestId) {
    requestId = REQUEST_ID_PATTERN.exec(rawText)?.[1] ?? null
  }
  return { body, requestId }
}

/** Classifies runtime Claude API errors in independent Bot provider mode via classifyProviderHttpFailure, preserving request ID. */
export function classifyClaudeBotProviderRuntimeFailure(
  message: Record<string, unknown>,
  providerId: string
): { kind: 'status'; tone: 'error'; text: string } | null {
  const rawText = extractRawFailureText(message)
  const status = inferHttpStatus(message, rawText)
  if (status === null) {
    return null
  }
  const { body, requestId } = extractBodyAndRequestId(message, rawText)
  const classified = classifyProviderHttpFailure({
    status,
    body,
    headers: requestId ? { 'request-id': requestId } : undefined,
    providerId
  })
  const suffix = classified.requestId ? ` (request_id: ${classified.requestId})` : ''
  return {
    kind: 'status',
    tone: 'error',
    text: `[${classified.code}] ${classified.message}${suffix}`
  }
}
