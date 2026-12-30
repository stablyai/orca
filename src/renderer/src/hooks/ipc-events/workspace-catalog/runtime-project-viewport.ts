import { useLayoutEffect } from 'react'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'

type ViewportRow =
  | HostSectionRow
  | { readonly type: 'project-bot' | 'project-bot-chat' | 'project-bot-read-error' }

type Viewport = {
  rows: readonly ViewportRow[]
  range: { startIndex: number; endIndex: number } | null
  stickyIndex: number | null
}

const sidebars = new Set<Viewport>()

export function useRuntimeProjectViewport(
  rows: Viewport['rows'],
  range: Viewport['range'],
  stickyIndex: number | null
): void {
  useLayoutEffect(() => {
    const viewport = { rows, range, stickyIndex }
    sidebars.add(viewport)
    return () => {
      sidebars.delete(viewport)
    }
  }, [rows, range, stickyIndex])
}

export function nextVisibleRuntimeProject(
  hostId: ExecutionHostId,
  pending: ReadonlySet<string>
): string | undefined {
  function candidate(row: ViewportRow | undefined): string | undefined {
    if (row?.type !== 'item' && row?.type !== 'header') {
      return undefined
    }
    if (row.type === 'header' && row.hostId && row.hostId !== hostId) {
      return undefined
    }
    const repo = row.type === 'header' ? (row.hostRepos?.get(hostId) ?? row.repo) : row.repo
    return repo && pending.has(repo.id) && getRepoExecutionHostId(repo) === hostId
      ? repo.id
      : undefined
  }
  for (const { rows, range, stickyIndex } of sidebars) {
    if (!range) {
      continue
    }
    const sticky = stickyIndex === null ? undefined : candidate(rows[stickyIndex])
    if (sticky) {
      return sticky
    }
    for (let index = range.startIndex; index <= range.endIndex; index++) {
      const repoId = candidate(rows[index])
      if (repoId) {
        return repoId
      }
    }
  }
  return undefined
}
