import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Section, Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { shortBranchName } from '../../worktree/row-presentation/worktree-display-name'

const matchesRow = (row: Worktree, query: ComposedSearchQuery): boolean =>
  includesComposedSearchText(row.displayName.toLowerCase(), query) ||
  includesComposedSearchText(shortBranchName(row.branch).toLowerCase(), query) ||
  includesComposedSearchText(row.repo.toLowerCase(), query)

const rowIdentity = (row: Worktree): string => `${row.hostId ?? ''}\0${row.worktreeId}`

/** Narrow feed sections to `query` while preserving enclosing host and project-group headers. */
export function narrowFeedSections(
  sections: readonly Section[],
  query: string,
  hostHeaderKeys: ReadonlySet<string>,
  extraRowMatch?: (worktree: Worktree) => boolean,
  workspaceLabel?: (row: Worktree) => string | undefined,
  ignoreGroupNames = false,
  inherited?: Set<string>
): Section[] {
  const searchQuery = toComposedSearchQuery(query)
  const result: Section[] = []
  let host: {
    section: Section
    emitted: boolean
    matchedByTitle: boolean
    matchedIds: Set<string>
  } | null = null
  const groups: {
    section: Section
    depth: number
    emitted: boolean
    matchedByTitle: boolean
    itemCount: number
  }[] = []
  const inMatchedAncestor = (): boolean =>
    (host?.matchedByTitle ?? false) || groups.some((frame) => frame.matchedByTitle)
  const emitAncestors = (): void => {
    for (const frame of host ? [host, ...groups] : groups) {
      if (!frame.emitted) {
        frame.emitted = true
        result.push(frame.section)
      }
    }
  }
  const recordMatch = (items: Section['data'], groupDelta: number): void => {
    if (host && !host.matchedByTitle) {
      items.forEach((item) => host!.matchedIds.add(rowIdentity(item.row)))
      host.section.count = host.matchedIds.size
    }
    groups.forEach((f) => !f.matchedByTitle && (f.section.count = f.itemCount += groupDelta))
  }
  const matchesTitle = (title: string) =>
    includesComposedSearchText(title.toLowerCase(), searchQuery)
  // All computers can share one header. A checkout's corrected title applies only to its own roots.
  const commonTitle = (section: Section, items: Section['data']): string | null => {
    if (!workspaceLabel || !section.repo) {
      return section.title
    }
    let title: string | undefined
    for (const { row, view } of items) {
      if (view.lineageDepth) {
        continue
      }
      const label = workspaceLabel(row) ?? section.title
      if (title !== undefined && title !== label) {
        return null
      }
      title = label
    }
    return title ?? section.title
  }
  const filterData = (section: Section, keepAll: boolean, mixed = false): Section['data'] => {
    if (keepAll) {
      return section.data
    }
    let matchedGroupDepth = Number.POSITIVE_INFINITY
    return section.data.filter((item) => {
      const depth = item.view.lineageDepth ?? 0
      if (depth <= matchedGroupDepth) {
        matchedGroupDepth = Number.POSITIVE_INFINITY
      }
      if (depth > matchedGroupDepth) {
        return true
      }
      if (
        extraRowMatch?.(item.row) ||
        (mixed && depth === 0 && matchesTitle(workspaceLabel?.(item.row) ?? section.title))
      ) {
        matchedGroupDepth = depth
        return true
      }
      return matchesRow(item.row, searchQuery)
    })
  }
  const narrowed = (
    section: Section,
    keepAll: boolean,
    data: Section['data'],
    count: number
  ): Section =>
    keepAll ? { ...section } : { ...section, data, count, pendingCreations: undefined }

  for (const section of sections) {
    if (hostHeaderKeys.has(section.key)) {
      groups.length = 0
      const matchedByTitle = matchesTitle(section.title)
      const data = filterData(section, matchedByTitle)
      const matchedIds = new Set(data.map((item) => rowIdentity(item.row)))
      host = {
        section: narrowed(section, matchedByTitle, data, matchedIds.size),
        emitted: false,
        matchedByTitle,
        matchedIds
      }
      if (matchedByTitle || data.length > 0) {
        host.emitted = true
        result.push(host.section)
      }
      continue
    }
    const depth = section.projectGroupDepth ?? 0
    while (groups.length > 0 && (groups.at(-1)?.depth ?? -1) >= depth) {
      groups.pop()
    }
    const title = commonTitle(section, section.data)
    const matchedByTitle =
      inMatchedAncestor() ||
      (!(section.isProjectGroup && ignoreGroupNames) && title !== null && matchesTitle(title))
    if (section.isProjectGroup) {
      const data = filterData(section, matchedByTitle)
      const folderCount = data.filter(
        (item) => item.row.workspaceKind === 'folder-workspace'
      ).length
      const frame = {
        section: narrowed(section, matchedByTitle, data, folderCount),
        depth,
        emitted: false,
        matchedByTitle,
        itemCount: folderCount
      }
      if (matchedByTitle || data.length > 0) {
        emitAncestors()
        recordMatch(data, folderCount)
        frame.emitted = true
        result.push(frame.section)
      }
      groups.push(frame)
      continue
    }
    const data = filterData(section, matchedByTitle, title === null)
    // Only matching rows: a creation has no name to match yet.
    if (matchedByTitle || data.length > 0) {
      emitAncestors()
      recordMatch(data, 1)
      const visible = matchedByTitle ? section : narrowed(section, false, data, data.length)
      const label = title ?? commonTitle(section, data) ?? section.title
      result.push(label === section.title ? visible : { ...visible, title: label })
    }
  }
  if (inherited) {
    // Children shown only for context cannot justify a filter change on another computer.
    for (const { data } of result) {
      for (const { row, view } of data) {
        if (view.lineageDepth && !matchesRow(row, searchQuery) && !extraRowMatch?.(row)) {
          inherited.add(getWorktreeRowIdentity(row))
        }
      }
    }
  }
  return result
}
