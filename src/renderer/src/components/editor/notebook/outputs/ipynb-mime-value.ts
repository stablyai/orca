import type { IpynbOutputItem } from '@/lib/editor/notebook/ipynb-parse'

// Why: indentation repeats on every nested line, so deep nesting grows pretty JSON quadratically.
const MAX_PRETTY_JSON_INDENT_CHARS = 2 * 1024 * 1024

/** nbformat stores these mimes as JSON values; every other mime holds (multiline) text. */
function isIpynbJsonMime(mime: string): boolean {
  return /^application\/(.*\+)?json$/.test(mime)
}

/** A parsed notebook JSON array or object: the values pretty-printing indents. */
type IpynbJsonContainer = unknown[] | Record<string, unknown>

function isIpynbJsonContainer(value: unknown): value is IpynbJsonContainer {
  return typeof value === 'object' && value !== null
}

function prettyJsonIndentFits(value: IpynbJsonContainer): boolean {
  let added = 0
  // Why: a work list, not recursion, so untrusted deep nesting cannot overflow the stack.
  const pending: [IpynbJsonContainer, number][] = [[value, 1]]
  for (
    let next = pending.pop();
    next && added <= MAX_PRETTY_JSON_INDENT_CHARS;
    next = pending.pop()
  ) {
    const [item, depth] = next
    const children = Array.isArray(item) ? item : Object.values(item)
    // Each child, and the closing bracket, starts a new indented line; object keys add a space after the colon.
    added += (children.length + 1) * (1 + 2 * depth) + (Array.isArray(item) ? 0 : children.length)
    for (const child of children) {
      if (isIpynbJsonContainer(child)) {
        pending.push([child, depth + 1])
      }
    }
  }
  return added <= MAX_PRETTY_JSON_INDENT_CHARS
}

function ipynbJsonText(value: unknown): string {
  // Why: a string JSON value (e.g. a loader script) is shown as its text, not an escaped JSON literal.
  if (typeof value === 'string') {
    return value
  }
  try {
    // Why: objects are sized too; deep object nesting grows pretty JSON as fast as deep arrays do.
    const indent = isIpynbJsonContainer(value) && !prettyJsonIndentFits(value) ? undefined : 2
    return JSON.stringify(value, null, indent)
  } catch {
    // Why: notebook JSON is untrusted; a value nested past the serializer's stack throws RangeError.
    return ''
  }
}

/** Takes the value, not the item, so compiler memoization survives live output rebuilding items. */
export function ipynbOutputItemText(mime: string, value: unknown): string {
  return isIpynbJsonMime(mime) ? ipynbJsonText(value) : ipynbMimeValueText(value)
}

/** A mime bundle value as text; nbformat joins multiline strings with no separator. */
export function ipynbMimeValueText(value: unknown): string {
  if (Array.isArray(value)) {
    // Why: notebook JSON is untrusted; String() throws on an item like {"toString":null}.
    return value.map((item) => (typeof item === 'string' ? item : '')).join('')
  }
  if (typeof value === 'string') {
    return value
  }
  if (value === undefined || value === null) {
    return ''
  }
  return typeof value === 'object' ? ipynbJsonText(value) : String(value)
}

/** nbformat stores SVG as text and other images as base64. */
export function ipynbImageDataUri(item: IpynbOutputItem): string | undefined {
  if (item.mime !== 'image/svg+xml') {
    // Why: nbformat may wrap the base64 payload across lines.
    const base64 = ipynbMimeValueText(item.value).replace(/\s/g, '')
    return base64 ? `data:${item.mime};base64,${base64}` : undefined
  }
  const svg = ipynbMimeValueText(item.value)
  return svg.trim() ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : undefined
}

/** Empty rich representations must not hide a later text result. JSON arrays are data, not lines. */
export function isRenderableItem({ mime, value }: IpynbOutputItem): boolean {
  if (mime === 'application/json' || mime.endsWith('+json')) {
    return true
  }
  if (!mime.startsWith('image/') && !mime.startsWith('text/')) {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((part) => typeof part === 'string' && /\S/.test(part))
  }
  return typeof value === 'string' ? /\S/.test(value) : value != null
}
