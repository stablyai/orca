import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { LineageRowProjection } from '../listing/lineage-row-projection'
import type { RenderRow } from '../listing/render-row'
import {
  getStickyHeaderRowProps,
  getVirtualRowTransform,
  VIRTUAL_ROW_TRAILING_GAP,
  type StickyPushRange
} from '../viewport/virtual-rows'
import { HOST_SECTION_SPINE_X } from './indentation'

export function getHostAwareStickyRowProps(
  vItem: Pick<VirtualItem, 'start' | 'size'>,
  pinned: boolean,
  push: StickyPushRange | null,
  hostInset: number
) {
  const props = getStickyHeaderRowProps(vItem, pinned, push)
  return hostInset > 0 ? { ...props, style: { ...props.style, paddingLeft: hostInset } } : props
}

/** Matching spine slice for pinned SectionHeader wrappers whose opaque surface covers the z-0 spine. */
export function HostSectionStickySpine(): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-worktree-host-spine=""
      className="pointer-events-none absolute inset-y-0 w-px"
      style={{ left: HOST_SECTION_SPINE_X }}
    />
  )
}

/** Paint one continuous vertical spine per visible expanded host section so virtual row gaps never break it. */
export function renderHostSectionSpines(
  args: {
    readonly renderRows: readonly RenderRow[]
    readonly projection: LineageRowProjection
    readonly draggingHostId: ExecutionHostId | null
  },
  virtualItems: readonly VirtualItem[]
): React.JSX.Element[] | null {
  const { sections } = args.projection.hostSectionLayout
  if (sections.length === 0 || virtualItems.length === 0) {
    return null
  }
  const spines: React.JSX.Element[] = []
  for (const section of sections) {
    if (args.draggingHostId === section.hostId) {
      continue
    }
    let firstChild: VirtualItem | null = null
    let lastChild: VirtualItem | null = null
    for (const vItem of virtualItems) {
      if (vItem.index <= section.headerIndex) {
        continue
      }
      if (vItem.index > section.endIndex) {
        break
      }
      if (!firstChild) {
        firstChild = vItem
      }
      lastChild = vItem
    }
    if (!firstChild || !lastChild) {
      continue
    }
    const top =
      firstChild.index === section.headerIndex + 1
        ? Math.max(0, firstChild.start - 4)
        : firstChild.start
    const includesBottom = lastChild.index === section.endIndex
    let trailingGap = 0
    if (includesBottom) {
      const lastRow = args.renderRows[lastChild.index]
      trailingGap =
        lastRow?.type === 'item' || lastRow?.type === 'folder-workspace'
          ? (args.projection.frames[lastChild.index]?.after ?? 0)
          : VIRTUAL_ROW_TRAILING_GAP
    }
    const height = Math.max(0, lastChild.end - top - trailingGap)
    if (height <= 0) {
      continue
    }
    spines.push(
      <div
        key={`host-spine:${section.hostId}:${section.headerIndex}`}
        aria-hidden="true"
        data-worktree-host-spine=""
        className="pointer-events-none absolute top-0 w-px"
        style={{
          left: HOST_SECTION_SPINE_X,
          height,
          transform: getVirtualRowTransform(top)
        }}
      />
    )
  }
  return spines.length > 0 ? spines : null
}
