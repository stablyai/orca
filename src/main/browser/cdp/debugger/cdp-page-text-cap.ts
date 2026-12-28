import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '#shared/validation/plain-record'

const MAX_PAGE_TEXT_CHARS = 1024 * 1024
const PAGE_TEXT_FIELDS = ['value', 'description', 'text']

/** Bounds text a page logged or threw: V8 aborts the app, uncatchably, while escaping a huge string to JSON. */
export function capPageTextInEvent(
  method: string,
  params: Record<string, unknown>
): Record<string, unknown> {
  if (method === 'Runtime.consoleAPICalled' && Array.isArray(params.args)) {
    const args: unknown[] = params.args
    if (args.reduce<number>((sum, arg) => sum + pageTextLength(arg), 0) > MAX_PAGE_TEXT_CHARS) {
      const share = Math.floor(MAX_PAGE_TEXT_CHARS / args.length)
      return { ...params, args: args.map((arg) => capPageText(arg, share)) }
    }
  }
  if (method === 'Runtime.exceptionThrown' && isPlainRecord(params.exceptionDetails)) {
    const { exception } = params.exceptionDetails
    if (pageTextLength(params.exceptionDetails) + pageTextLength(exception) > MAX_PAGE_TEXT_CHARS) {
      const details = { ...params.exceptionDetails, exception: capPageText(exception) }
      return { ...params, exceptionDetails: capPageText(details) }
    }
  }
  return params
}

function pageTextLength(source: unknown): number {
  let length = 0
  if (isPlainRecord(source)) {
    for (const field of PAGE_TEXT_FIELDS) {
      const text = source[field]
      length += typeof text === 'string' ? text.length : 0
    }
  }
  return length
}

function capPageText(source: unknown, limit = MAX_PAGE_TEXT_CHARS): unknown {
  if (!isPlainRecord(source)) {
    return source
  }
  const capped = { ...source }
  for (const field of PAGE_TEXT_FIELDS) {
    const text = capped[field]
    if (typeof text === 'string') {
      capped[field] = ellipsizeCodeUnits(text, limit)
    }
  }
  return capped
}
