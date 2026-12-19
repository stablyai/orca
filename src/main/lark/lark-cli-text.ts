// Readable message extraction and secret-free error formatting for `orca lark`.
import {
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage } from './lark-rest-client'

function collectCardText(node: unknown, out: string[], depth = 0): void {
  if (depth > 8 || node === null || node === undefined) {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectCardText(item, out, depth + 1)
    }
    return
  }
  const record = asLarkRecord(node)
  if (!record) {
    return
  }
  if (typeof record.raw_card_content === 'string') {
    try {
      collectCardText(JSON.parse(record.raw_card_content), out, depth + 1)
      return
    } catch {
      // Fall through to inspect any remaining structured fields.
    }
  }
  const tag = asLarkString(record.tag)
  if (tag === 'a') {
    const label = asLarkString(record.text)?.trim() ?? ''
    const href = asLarkString(record.href)?.trim() ?? ''
    const formatted = label && href && label !== href ? `${label} (${href})` : label || href
    if (formatted) {
      out.push(formatted)
    }
    return
  }
  if (tag === 'markdown' || tag === 'plain_text' || tag === 'lark_md' || tag === 'text') {
    const value = asLarkString(record.content) ?? asLarkString(record.text)
    if (value?.trim()) {
      out.push(value.trim())
    }
    return
  }
  if (typeof record.title === 'string' && record.title.trim()) {
    out.push(record.title.trim())
  } else if (record.title) {
    collectCardText(record.title, out, depth + 1)
  }
  if (record.header) {
    collectCardText(record.header, out, depth + 1)
  }
  if (record.body) {
    collectCardText(record.body, out, depth + 1)
  }
  if (record.elements) {
    collectCardText(record.elements, out, depth + 1)
  }
  if (record.text && tag !== 'button') {
    collectCardText(record.text, out, depth + 1)
  }
}

/** Extracts readable text from a listed Feishu / Lark message, including Card JSON 2.0 payloads. */
export function extractReadableLarkMessage(
  msg: Pick<LarkListedMessage, 'msgType' | 'bodyContent'>,
  botOpenId?: string
): string {
  const raw = msg.bodyContent ?? ''
  if (msg.msgType === 'interactive' && raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      const parts: string[] = []
      collectCardText(parsed, parts)
      if (parts.length > 0) {
        return parts.join('\n')
      }
    } catch {
      // Fall through to generic extraction.
    }
  }
  const extracted = extractLarkMessageText(msg.msgType, raw, [], botOpenId)
  return extracted || `[${msg.msgType}]`
}

/** Translates Lark Open API failures into concise messages without exposing credentials or tokens. */
export function formatLarkCliApiError(error: unknown): Error {
  if (!(error instanceof LarkApiError)) {
    return error instanceof Error ? error : new Error('Feishu / Lark request failed.')
  }
  if (isLarkAuthError(error)) {
    return new Error(
      'Feishu / Lark rejected the app credentials. Reconnect the app in Orca Settings.'
    )
  }
  if (isLarkPermissionPendingError(error)) {
    return new Error(
      'Feishu / Lark denied this action because the app is missing a required permission or admin approval.'
    )
  }
  if (error.httpStatus === 429) {
    return new Error('Feishu / Lark rate-limited the request. Try again in a moment.')
  }
  if (error.code === 230011) {
    return new Error('That Feishu / Lark message was recalled or no longer exists.')
  }
  if (error.code === 230002 || error.code === 230027) {
    return new Error('This bot is not in that Feishu / Lark chat, or cannot access it.')
  }
  if (error.code === 230072) {
    return new Error('Thread replies (--in-thread) are not supported in that Feishu / Lark chat.')
  }
  if (error.code === 231001) {
    return new Error('That Feishu / Lark emoji type is not recognized.')
  }
  const suffix = error.code !== null ? ` (code ${error.code})` : ` (HTTP ${error.httpStatus})`
  return new Error(`Feishu / Lark refused the request${suffix}.`)
}
