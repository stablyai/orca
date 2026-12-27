import React, { useMemo } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import type { RenderRow } from '../listing/render-row'
import { getProjectDividerRowIndexes } from './project-divider-rows'
import { getVirtualRowTransform } from './virtual-rows'

const NO_DIVIDERS: ReadonlySet<number> = new Set()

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
