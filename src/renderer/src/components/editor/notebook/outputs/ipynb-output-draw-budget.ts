import { NOTEBOOK_RAW_TEXT_MAX_CHARS } from '../../../../../../shared/editor/notebooks/notebook-size-limits'
import type { IpynbCell, IpynbOutput } from '../document/ipynb-parse'
import { isRenderableMime } from './IpynbCellOutputs'
import { ipynbOutputItemText } from './ipynb-mime-value'

function drawnChars(output: IpynbOutput): number {
  if (output.kind === 'stream') {
    return output.text.length
  }
  if (output.kind === 'error') {
    return (output.traceback || output.message).length
  }
  const item = output.items.find((candidate) => isRenderableMime(candidate.mime))
  return item ? ipynbOutputItemText(item.mime, item.value).length : 0
}

/**
 * Cells whose saved outputs are not drawn. Only a notebook past the text file limit has any: it
 * draws outputs in cell order up to that limit, so it never draws more than a notebook that size.
 */
export function cellsPastOutputDrawBudget(
  contentLength: number,
  cells: readonly IpynbCell[]
): ReadonlySet<IpynbCell> {
  const hidden = new Set<IpynbCell>()
  if (contentLength <= NOTEBOOK_RAW_TEXT_MAX_CHARS) {
    return hidden
  }
  let drawn = 0
  for (const cell of cells) {
    const chars = cell.outputs.reduce((sum, output) => sum + drawnChars(output), 0)
    if (drawn + chars > NOTEBOOK_RAW_TEXT_MAX_CHARS) {
      hidden.add(cell)
    } else {
      drawn += chars
    }
  }
  return hidden
}
