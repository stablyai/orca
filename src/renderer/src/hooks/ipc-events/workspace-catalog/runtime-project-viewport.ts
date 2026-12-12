import { useLayoutEffect, type RefObject } from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import type { HostSectionRow } from '../../../../../shared/sidebar-list/hosts/host-section-rows'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

type VisibleRepos = (hostId: ExecutionHostId) => readonly string[]
const sidebars = new Set<VisibleRepos>()

export function registerRuntimeProjectViewport(read: VisibleRepos): () => void {
  sidebars.add(read)
  return () => {
    sidebars.delete(read)
  }
}

export function visibleRuntimeProjectIds(hostId: ExecutionHostId): Set<string> | null {
  if (sidebars.size === 0) {
    return null
  }
  return new Set(Array.from(sidebars).flatMap((read) => read(hostId)))
}

export function useRuntimeProjectViewport(
  rows: readonly HostSectionRow[],
  items: readonly VirtualItem[],
  scrollRef: RefObject<HTMLElement | null>
): void {
  useLayoutEffect(
    () =>
      registerRuntimeProjectViewport((hostId) => {
        const scroll = scrollRef.current
        const ids: string[] = []
        if (!scroll) {
          return ids
        }
        for (const item of items) {
          if (
            item.end <= scroll.scrollTop ||
            item.start >= scroll.scrollTop + scroll.clientHeight
          ) {
            continue
          }
          const row = rows[item.index]
          if (row?.type !== 'header' && row?.type !== 'item') {
            continue
          }
          if (row.type === 'header' && row.hostId && row.hostId !== hostId) {
            continue
          }
          const repo = row.type === 'header' ? (row.hostRepos?.get(hostId) ?? row.repo) : row.repo
          if (repo && getRepoExecutionHostId(repo) === hostId) {
            ids.push(repo.id)
          }
        }
        return ids
      }),
    [items, rows, scrollRef]
  )
}
