import type { IpynbCell, IpynbOutput, IpynbOutputItem } from '../document/ipynb-parse'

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

/**
 * `JSON.stringify(value, null, 2).length`, the text the output view draws, measured without
 * building it. Once past `limit` it stops and returns Infinity, so an output far over the
 * budget costs no more than the budget to measure.
 */
export function prettyJsonLength(value: unknown, limit: number): number {
  let total = 0
  const add = (chars: number): boolean => (total += chars) <= limit
  // Escaping only lengthens a string, so one already past the limit is not copied to escape it.
  const addString = (text: string): boolean =>
    text.length + 2 > limit - total ? add(text.length + 2) : add(JSON.stringify(text).length)
  const walk = (node: unknown, depth: number): boolean => {
    if (node === null || !isJsonValue(node)) {
      return add(4)
    }
    if (typeof node === 'string') {
      return addString(node)
    }
    if (typeof node === 'number') {
      return add(Number.isFinite(node) ? String(node).length : 4)
    }
    if (typeof node === 'boolean') {
      return add(node ? 4 : 5)
    }
    if (typeof node !== 'object') {
      return add(4)
    }
    // Each entry starts on its own indented line, after a comma unless it is the first.
    const pad = (depth + 1) * 2
    let count = 0
    if (Array.isArray(node)) {
      for (const item of node) {
        if (!add(1 + pad + (count > 0 ? 1 : 0)) || !walk(item, depth + 1)) {
          return false
        }
        count += 1
      }
    } else if (isJsonObject(node)) {
      for (const key of Object.keys(node)) {
        // Read one value at a time, so measuring stops before the values past the limit.
        const item = node[key]
        if (!isJsonValue(item)) {
          continue
        }
        if (!add(1 + pad + (count > 0 ? 1 : 0) + 2) || !addString(key) || !walk(item, depth + 1)) {
          return false
        }
        count += 1
      }
    }
    // Brackets, plus the closing line's newline and indent when there were entries.
    return add(count === 0 ? 2 : 3 + depth * 2)
  }
  return walk(value, 0) ? total : Number.POSITIVE_INFINITY
}

function mimeValueChars(value: unknown, limit: number): number {
  if (typeof value === 'string') {
    return value.length
  }
  if (Array.isArray(value)) {
    let chars = 0
    for (const item of value) {
      chars += typeof item === 'string' ? item.length : 0
    }
    return chars
  }
  return value !== null && typeof value === 'object' ? prettyJsonLength(value, limit) : 0
}

function outputDrawChars(output: IpynbOutput, limit: number): number {
  if (output.kind === 'stream') {
    return output.text.length
  }
  if (output.kind === 'error') {
    return output.traceback.length || output.name.length + output.message.length
  }
  const item = drawnOutputItem(output)
  return item ? mimeValueChars(item.value, limit) : 0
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
