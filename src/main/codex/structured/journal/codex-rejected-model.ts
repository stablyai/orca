import { readRecord } from '../../app-server/codex-item-field-readers'

const MAX_MODEL_ERROR_SCAN_CHARS = 2048
// Strict model-ID boundary so untrusted provider prose or URLs never enter the user sentence.
const SAFE_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,126}[A-Za-z0-9]$/
const UNQUOTED_MODEL_ID_MARKER = /[0-9._:/-]/
const UNSAFE_MODEL_ID_PREFIX = /^(?:https?|ftp|file|mailto|data|javascript):|^www\./i

const QUOTED_MODEL_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s(])(?:the\s+)?(['"`])([^\s'"`]+)\1\s+model\s+(?:does\s+not\s+exist|was\s+not\s+found|not\s+found|is\s+not\s+(?:supported|available|found|valid|accessible|enabled)|is\s+(?:unavailable|unsupported)|cannot\s+be\s+used|has\s+been\s+deprecated)\b/i,
  /\bmodel(?:\s+(?:id|name))?\s+(['"`])([^\s'"`]+)\1\s+(?:does\s+not\s+exist|was\s+not\s+found|not\s+found|is\s+not\s+(?:supported|available|found|valid|accessible|enabled)|is\s+(?:unavailable|unsupported)|cannot\s+be\s+used|has\s+been\s+deprecated)\b/i,
  /\b(?:(?:unknown|invalid|unsupported|unavailable|unrecognized|missing|no\s+such|(?:cannot|could\s+not|couldn't)\s+(?:find|use))\s+model|model(?:\s+(?:id|name))?\s*(?:not\s+found\s*)?[:=])\s*(['"`])([^\s'"`]+)\1/i
]

const UNQUOTED_MODEL_PATTERNS: readonly RegExp[] = [
  /\bmodel\s+(\S+)\s+(?:does\s+not\s+exist|was\s+not\s+found|not\s+found|is\s+not\s+(?:supported|available|found|valid|accessible|enabled)|is\s+(?:unavailable|unsupported)|cannot\s+be\s+used|has\s+been\s+deprecated)\b/i,
  /\b(?:(?:unknown|invalid|unsupported|unavailable|unrecognized)\s+model|model\s+not\s+found)\s*[:=]\s*([^\s,;!?)\]]+)/i
]

function safeRejectedModelId(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  const trimmed = value.trim()
  if (
    !SAFE_MODEL_ID_PATTERN.test(trimmed) ||
    trimmed.includes('://') ||
    trimmed.includes('//') ||
    trimmed.includes('..') ||
    UNSAFE_MODEL_ID_PREFIX.test(trimmed)
  ) {
    return undefined
  }
  return trimmed
}

function extractRejectedModelId(text: string): string | undefined {
  const sample = text.slice(0, MAX_MODEL_ERROR_SCAN_CHARS)
  for (const pattern of QUOTED_MODEL_PATTERNS) {
    const candidate = safeRejectedModelId(pattern.exec(sample)?.[2])
    if (candidate) {
      return candidate
    }
  }
  for (const pattern of UNQUOTED_MODEL_PATTERNS) {
    const raw = pattern.exec(sample)?.[1]?.replace(/\.$/, '')
    const candidate =
      raw && UNQUOTED_MODEL_ID_MARKER.test(raw) ? safeRejectedModelId(raw) : undefined
    if (candidate) {
      return candidate
    }
  }
  return undefined
}

export function codexRejectedModel(payload: unknown, fallback?: string): string | undefined {
  const error = readRecord(readRecord(payload).error)
  const fromMessage =
    typeof error.message === 'string' ? extractRejectedModelId(error.message) : undefined
  if (fromMessage) {
    return fromMessage
  }
  const fromDetails =
    typeof error.additionalDetails === 'string'
      ? extractRejectedModelId(error.additionalDetails)
      : undefined
  return fromDetails ?? safeRejectedModelId(fallback)
}
