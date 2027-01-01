import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import type { Section, Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { shortBranchName } from '../../worktree/row-presentation/worktree-display-name'

const matchesRow = (row: Worktree, query: ComposedSearchQuery): boolean =>
  includesComposedSearchText(foldSearchText(row.displayName.toLowerCase()), query) ||
  includesComposedSearchText(foldSearchText(shortBranchName(row.branch).toLowerCase()), query) ||
  includesComposedSearchText(foldSearchText(row.repo.toLowerCase()), query)

const rowIdentity = (row: Worktree): string => `${row.hostId ?? ''}\0${row.worktreeId}`

/** Narrow feed sections to `query` while preserving enclosing host and project-group headers. */
export function narrowFeedSections(
  sections: readonly Section[],
  query: string,
  hostHeaderKeys: ReadonlySet<string>,
  extraRowMatch?: (worktree: Worktree) => boolean
): Section[] {
  const searchQuery = toComposedSearchQuery(foldSearchText(query.trim()))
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
  const filterData = (section: Section, keepAll: boolean): Section['data'] => {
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
      if (extraRowMatch?.(item.row)) {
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
      const matchedByTitle = includesComposedSearchText(
        foldSearchText(section.title.toLowerCase()),
        searchQuery
      )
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
    const canonicalKey = section.collapseKey ?? section.key
    const isAllLane = canonicalKey === 'all' || canonicalKey.startsWith('all:host:')
    const matchedByTitle =
      inMatchedAncestor() ||
      (!isAllLane &&
        includesComposedSearchText(foldSearchText(section.title.toLowerCase()), searchQuery))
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
    const data = filterData(section, matchedByTitle)
    // Only matching rows: a creation has no name to match yet.
    if (matchedByTitle || data.length > 0) {
      emitAncestors()
      recordMatch(data, 1)
      result.push(matchedByTitle ? section : narrowed(section, false, data, data.length))
    }
  }
  return result
}
