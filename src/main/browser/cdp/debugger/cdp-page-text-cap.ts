import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '#shared/validation/plain-record'

const MAX_PAGE_TEXT_CHARS = 1024 * 1024
/** Shorter strings are never cut, so protocol fields such as type and objectId stay intact. */
const LONG_TEXT_CHARS = 1024

/** Bounds text a page logged or threw: V8 aborts the app, uncatchably, while escaping a huge string to JSON. */
export function capPageTextInEvent(
  method: string,
  params: Record<string, unknown>
): Record<string, unknown> {
  if (method !== 'Runtime.consoleAPICalled' && method !== 'Runtime.exceptionThrown') {
    return params
  }
  const longText = { count: 0, chars: 0 }
  tallyLongText(params, longText)
  if (longText.chars <= MAX_PAGE_TEXT_CHARS) {
    return params
  }
  const limit = Math.max(LONG_TEXT_CHARS, Math.floor(MAX_PAGE_TEXT_CHARS / longText.count))
  return cutLongTextInRecord(params, limit)
}

function tallyLongText(node: unknown, longText: { count: number; chars: number }): void {
  if (typeof node === 'string') {
    if (node.length > LONG_TEXT_CHARS) {
      longText.count += 1
      longText.chars += node.length
    }
  } else if (Array.isArray(node)) {
    for (const item of node) {
      tallyLongText(item, longText)
    }
  } else if (isPlainRecord(node)) {
    for (const key in node) {
      tallyLongText(node[key], longText)
    }
  }
}

function cutLongText(node: unknown, limit: number): unknown {
  if (typeof node === 'string') {
    return ellipsizeCodeUnits(node, limit)
  }
  if (Array.isArray(node)) {
    return node.map((item) => cutLongText(item, limit))
  }
  return isPlainRecord(node) ? cutLongTextInRecord(node, limit) : node
}

function cutLongTextInRecord(
  record: Record<string, unknown>,
  limit: number
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, cutLongText(value, limit)])
  )
}
