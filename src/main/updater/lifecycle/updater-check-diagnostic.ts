import { homedir } from 'node:os'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'

const DETAIL_MAX_CODE_UNITS = 240
const IPC_WRAPPER_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/
const HEADERS_TAIL_RE = /\r?\nHeaders:[\s\S]*$/
const HTML_DOC_RE = /<!DOCTYPE[\s\S]*|<html[\s\S]*|<head[\s\S]*|<body[\s\S]*/i
const HTML_TAG_RE = /<[^>]+>/g
const STACK_TAIL_RE = /\s+at\s+[\s\S]*$/
const URL_TOKEN_RE = /https?:\/\/[^\s"'<>)]+/gi
const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+\S+/gi

export function sanitizeUrlForDiagnostic(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.origin !== 'null') {
      return `${parsed.origin}${parsed.pathname}`
    }
  } catch {
    // Fall through to pattern-based redaction for malformed URLs.
  }
  return rawUrl.replace(/:\/\/[^/@\s]+@/g, '://').replace(/[?#]\S+/g, '')
}

function readProperty(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined
}

function readErrorStatusCode(error: object): number | undefined {
  const statusCode = readProperty(error, 'statusCode')
  return typeof statusCode === 'number' && Number.isFinite(statusCode) ? statusCode : undefined
}

function readErrorCode(error: object): string | undefined {
  const code = readProperty(error, 'code')
  return typeof code === 'string' && code.trim() ? code.trim() : undefined
}

function extractRawErrorText(
  raw: unknown,
  depth = 0
): { text: string; statusCode?: number; code?: string } {
  if (typeof raw === 'string') {
    return { text: raw }
  }
  if (!raw || typeof raw !== 'object' || depth > 3) {
    return { text: '' }
  }
  const rawMessage = readProperty(raw, 'message')
  const message = typeof rawMessage === 'string' ? rawMessage : ''
  const statusCode = readErrorStatusCode(raw)
  const code = readErrorCode(raw)
  const cause = readProperty(raw, 'cause')
  const causeExtracted = cause ? extractRawErrorText(cause, depth + 1) : { text: '' }
  const causeText = causeExtracted.text

  let text = message.trim()
  if (causeText && (!text || /^fetch failed$/i.test(text))) {
    text = causeText
  } else if (causeText && !text.includes(causeText) && text.length < 40) {
    text = `${text}: ${causeText}`
  }
  return {
    text,
    statusCode: statusCode ?? causeExtracted.statusCode,
    code: code ?? causeExtracted.code
  }
}

function redactHomeDirectory(text: string): string {
  let home = ''
  try {
    home = homedir()
  } catch {
    return text
  }
  if (!home) {
    return text
  }
  let result = text.replaceAll(home, '<home>')
  const posixHome = home.replaceAll('\\', '/')
  if (posixHome !== home) {
    result = result.replaceAll(posixHome, '<home>')
  }
  return result
}

export function formatUpdaterCheckDetail(raw: unknown): string | undefined {
  const extracted = extractRawErrorText(raw)
  if (!extracted.text) {
    return undefined
  }
  // Strip ANSI/control bytes before regex redaction so escape sequences cannot split auth tokens.
  let text = stripAnsiEscapeSequences(extracted.text)
    .replace(TERMINAL_CONTROL_CHARACTER_PATTERN, ' ')
    .replace(IPC_WRAPPER_RE, '')
    .replace(HEADERS_TAIL_RE, '')
    .replace(HTML_DOC_RE, '')
    .replace(HTML_TAG_RE, ' ')
    .replace(STACK_TAIL_RE, '')
    .replace(URL_TOKEN_RE, (match) => sanitizeUrlForDiagnostic(match))
    .replace(AUTH_SCHEME_RE, '$1 <redacted>')
  text = redactHomeDirectory(text).replace(/\s+/g, ' ').trim()
  if (
    extracted.statusCode !== undefined &&
    !new RegExp(`\\b${extracted.statusCode}\\b`).test(text)
  ) {
    text = text ? `HTTP ${extracted.statusCode}: ${text}` : `HTTP ${extracted.statusCode}`
  }
  if (extracted.code && !text.includes(extracted.code)) {
    text = text ? `${extracted.code}: ${text}` : extracted.code
  }
  if (!text || text === 'Unknown error') {
    return undefined
  }
  return sliceAtCodeUnitLimit(text, DETAIL_MAX_CODE_UNITS).trimEnd() || undefined
}

export function describeFetchDiagnostic(
  url: string,
  error: unknown,
  timeoutLabel?: string
): string {
  const safeUrl = sanitizeUrlForDiagnostic(url)
  if (timeoutLabel) {
    return `Timeout (${timeoutLabel}) fetching ${safeUrl}`
  }
  const detail = formatUpdaterCheckDetail(error)
  if (!detail) {
    return `Request failed fetching ${safeUrl}`
  }
  if (detail.includes(safeUrl)) {
    return detail
  }
  return `${detail} fetching ${safeUrl}`
}
