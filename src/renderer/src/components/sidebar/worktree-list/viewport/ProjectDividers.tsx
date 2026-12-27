import React, { useMemo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import type { RenderRow } from '../listing/render-row'
import { getVirtualRowTransform } from './virtual-rows'

const NO_DIVIDERS: ReadonlySet<number> = new Set()

/** Rows that start a project, or a project group, after an earlier one in the same section. */
function getProjectDividerRowIndexes(rows: readonly RenderRow[]): ReadonlySet<number> {
  const indexes = new Set<number>()
  let previous: { depth: number; label?: string } | null = null
  rows.forEach((row, index) => {
    if (row.type === 'host-header' || (row.type === 'header' && row.icon.kind !== 'project')) {
      previous = null
      return
    }
    if (row.type !== 'header' && row.type !== 'project-window-marker') {
      return
    }
    const depth = row.projectGroupDepth ?? 0
    // A project open in other windows on some hosts lists those markers under its own header.
    const continuesProject = row.type === 'project-window-marker' && row.label === previous?.label
    if (previous && depth <= previous.depth && !continuesProject) {
      indexes.add(index)
    }
    previous = { depth, label: row.label }
  })
  return indexes
}

/** Drawn over the row boundary, outside the rows, so measured heights and sticky headers stay as they are. */
export function ProjectDividers({
  rows,
  virtualItems,
  groupBy,
  settings
}: {
  rows: readonly RenderRow[]
  virtualItems: readonly Pick<VirtualItem, 'index' | 'key' | 'start'>[]
  groupBy: WorktreeGroupBy
  settings: Pick<GlobalSettings, 'showSidebarProjectDividers'> | null
}): React.JSX.Element {
  const enabled = groupBy === 'repo' && settings?.showSidebarProjectDividers === true
  const indexes = useMemo(
    () => (enabled ? getProjectDividerRowIndexes(rows) : NO_DIVIDERS),
    [enabled, rows]
  )
  return (
    <>
      {virtualItems.map((item) =>
        indexes.has(item.index) ? (
          <div
            key={item.key}
            aria-hidden="true"
            data-sidebar-project-divider={item.index}
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-worktree-sidebar-section-divider"
            style={{ transform: getVirtualRowTransform(item.start) }}
          />
        ) : null
      )}
    </>
  )
}
