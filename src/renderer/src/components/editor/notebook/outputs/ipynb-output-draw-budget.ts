import type { IpynbCell, IpynbOutput, IpynbOutputItem } from '../document/ipynb-parse'
import { ipynbMimeValueText, isIpynbJsonMime } from './ipynb-mime-value'

/**
 * Output text, images and HTML a notebook draws at once. Drawn output is normally no larger than
 * the file, so notebooks under the 50 MiB text-file limit still draw all of their output.
 */
export const NOTEBOOK_OUTPUT_DRAW_BUDGET_CHARS = 50 * 1024 * 1024

function isRenderableMime(mime: string): boolean {
  return (
    mime.startsWith('image/') ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime.endsWith('+json')
  )
}

/** Items arrive richest-first; like Jupyter, a display shows only its best representation. */
export function drawnOutputItem(output: IpynbOutput): IpynbOutputItem | undefined {
  return output.kind === 'display'
    ? output.items.find((candidate) => isRenderableMime(candidate.mime))
    : undefined
}

/** Parsed JSON objects: plain records of their keys' values. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonValue(value: unknown): boolean {
  return value !== undefined && typeof value !== 'function' && typeof value !== 'symbol'
}

/** JSON output nested deeper than this many levels is hidden rather than measured. */
export const MAX_MEASURED_JSON_DEPTH = 256

/** Characters `JSON.stringify` writes for `text`, or Infinity once that passes `room`. */
function escapedStringChars(text: string, room: number): number {
  // Escaping never shortens a string, so one already too long is not scanned.
  if (text.length + 2 > room) {
    return Number.POSITIVE_INFINITY
  }
  let chars = 2
  for (let index = 0; index < text.length && chars <= room; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 0x22 || code === 0x5c || (code >= 8 && code <= 13 && code !== 11)) {
      chars += 2
    } else if (code < 0x20) {
      chars += 6
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      // A surrogate pair is written as is; a lone surrogate as a \u escape.
      if (next >= 0xdc00 && next <= 0xdfff) {
        chars += 2
        index += 1
      } else {
        chars += 6
      }
    } else {
      chars += code >= 0xdc00 && code <= 0xdfff ? 6 : 1
    }
  }
  return chars <= room ? chars : Number.POSITIVE_INFINITY
}

/**
 * `JSON.stringify(value, null, 2).length`, the text the output view draws, measured without
 * building it. Once past `limit` it stops and returns Infinity, so an output far over the
 * budget costs no more than the budget to measure. It walks with its own stack, so deep JSON
 * cannot overflow the call stack; JSON nested past MAX_MEASURED_JSON_DEPTH also returns Infinity.
 */
export function prettyJsonLength(value: unknown, limit: number): number {
  let total = 0
  const add = (chars: number): boolean => (total += chars) <= limit
  // Containers still to measure. Each entry is charged before its container is pushed, so the
  // stack never holds more containers than the budget has characters.
  const pending: { node: object; depth: number }[] = []
  const addValue = (node: unknown, depth: number): boolean => {
    if (node === null || !isJsonValue(node)) {
      return add(4)
    }
    if (typeof node === 'string') {
      return add(escapedStringChars(node, limit - total))
    }
    if (typeof node === 'number') {
      return add(Number.isFinite(node) ? String(node).length : 4)
    }
    if (typeof node === 'boolean') {
      return add(node ? 4 : 5)
    }
    if (typeof node !== 'object' || depth >= MAX_MEASURED_JSON_DEPTH) {
      return typeof node === 'object' ? false : add(4)
    }
    pending.push({ node, depth })
    return true
  }
  if (!addValue(value, 0)) {
    return Number.POSITIVE_INFINITY
  }
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, depth } = next
    // Even empty, a container needs its brackets: with no room for them, its keys are never read.
    if (limit - total < 2) {
      return Number.POSITIVE_INFINITY
    }
    // Each entry starts on its own indented line, after a comma unless it is the first.
    const pad = (depth + 1) * 2
    let count = 0
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index += 1) {
        const item: unknown = node[index]
        if (!add(1 + pad + (count > 0 ? 1 : 0)) || !addValue(item, depth + 1)) {
          return Number.POSITIVE_INFINITY
        }
        count += 1
      }
    } else if (isJsonObject(node)) {
      // Read one key and value at a time, so measuring stops before the ones past the limit.
      for (const key in node) {
        if (!Object.hasOwn(node, key)) {
          continue
        }
        const item = node[key]
        if (!isJsonValue(item)) {
          continue
        }
        if (
          !add(1 + pad + (count > 0 ? 1 : 0) + 2) ||
          !add(escapedStringChars(key, limit - total)) ||
          !addValue(item, depth + 1)
        ) {
          return Number.POSITIVE_INFINITY
        }
        count += 1
      }
    }
    // Brackets, plus the closing line's newline and indent when there were entries.
    if (!add(count === 0 ? 2 : 3 + depth * 2)) {
      return Number.POSITIVE_INFINITY
    }
  }
  return total
}

function mimeValueChars({ mime, value }: IpynbOutputItem, limit: number): number {
  if (typeof value === 'string') {
    return value.length
  }
  // Why: a JSON mime draws any value, arrays too, as JSON text; indented is its longest form.
  if (isIpynbJsonMime(mime)) {
    return prettyJsonLength(value, limit)
  }
  if (Array.isArray(value)) {
    let chars = 0
    for (const item of value) {
      chars += typeof item === 'string' ? item.length : 0
    }
    return chars
  }
  if (value !== null && typeof value === 'object') {
    return prettyJsonLength(value, limit)
  }
  // A number or boolean draws as the view writes it; the text is a few characters at most.
  return ipynbMimeValueText(value).length
}

function outputDrawChars(output: IpynbOutput, limit: number): number {
  if (output.kind === 'stream') {
    return output.text.length
  }
  if (output.kind === 'error') {
    return output.traceback.length || output.name.length + output.message.length
  }
  const item = drawnOutputItem(output)
  return item ? mimeValueChars(item, limit) : 0
}

/** Outputs past the budget, in document order; an output that does not fit is skipped whole. */
export function selectHiddenNotebookOutputs(
  cells: readonly IpynbCell[],
  budgetChars = NOTEBOOK_OUTPUT_DRAW_BUDGET_CHARS
): ReadonlySet<IpynbOutput> | null {
  let remaining = budgetChars
  let hidden: Set<IpynbOutput> | null = null
  for (const cell of cells) {
    for (const output of cell.outputs) {
      const chars = outputDrawChars(output, remaining)
      if (chars <= remaining) {
        remaining -= chars
      } else {
        hidden ??= new Set()
        hidden.add(output)
      }
    }
  }
  return hidden
}
