import type { RenderRow } from '../listing/render-row'

/** Rows that start a project, or a project group, after an earlier one in the same section. */
export function getProjectDividerRowIndexes(rows: readonly RenderRow[]): ReadonlySet<number> {
  const indexes = new Set<number>()
  let previous: { depth: number; projectKey?: string } | null = null
  rows.forEach((row, index) => {
    if (row.type === 'host-header' || (row.type === 'header' && row.icon.kind !== 'project')) {
      previous = null
      return
    }
    if (row.type !== 'header' && row.type !== 'project-window-marker') {
      return
    }
    const depth = row.projectGroupDepth ?? 0
    const projectKey = row.type === 'header' ? row.key : row.projectKey
    // A project open in other windows on some hosts lists those markers under its own header.
    const continuesProject = projectKey !== undefined && projectKey === previous?.projectKey
    if (previous && depth <= previous.depth && !continuesProject) {
      indexes.add(index)
    }
    previous = { depth, projectKey }
  })
  return indexes
}
