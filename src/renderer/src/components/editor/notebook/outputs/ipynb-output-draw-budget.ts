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

function mimeValueChars(value: unknown): number {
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
  // Why: measure the pretty-printed text the output view draws, not the compact form.
  return value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2).length : 0
}

function outputDrawChars(output: IpynbOutput): number {
  if (output.kind === 'stream') {
    return output.text.length
  }
  if (output.kind === 'error') {
    return output.traceback.length || output.name.length + output.message.length
  }
  const item = drawnOutputItem(output)
  return item ? mimeValueChars(item.value) : 0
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
      const chars = outputDrawChars(output)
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
