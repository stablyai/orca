import {
  nameSearchMatches,
  withNameSearchTypos,
  WORKSPACE_NAME_SEARCH_PAIRS,
  type NameSearchQuery
} from '#shared/palette-match/name-search-match'
import type {
  Section,
  Worktree,
  WorkspaceListItem
} from '../../worktree/workspace-list/workspace-list-types'
import { shortBranchName } from '../../worktree/row-presentation/worktree-display-name'

/** The headers above a row and the host it shows join its fields, so `buildserver invoicing` finds both. */
const matchesRow = (
  { row, view }: WorkspaceListItem,
  query: NameSearchQuery,
  headerTitles: readonly string[]
): boolean =>
  nameSearchMatches(
    query,
    [
      row.displayName,
      shortBranchName(row.branch),
      row.repo,
      view.hostContextLabel,
      ...headerTitles
    ],
    WORKSPACE_NAME_SEARCH_PAIRS
  )

const rowIdentity = (row: Worktree): string => `${row.hostId ?? ''}\0${row.worktreeId}`

/** The All heading names no workspace, so neither it nor its rows match its title. */
const isAllLane = (section: Section): boolean => {
  const key = section.collapseKey ?? section.key
  return key === 'all' || key.startsWith('all:host:')
}

/**
 * Narrow feed sections to `query` while preserving enclosing host and project-group headers;
 * typos get their turn only when no row matched exactly.
 */
export function narrowFeedSections(
  sections: readonly Section[],
  query: NameSearchQuery,
  hostHeaderKeys: ReadonlySet<string>,
  headerTitlesOf: (section: Section) => readonly string[],
  extraRowMatch?: (worktree: Worktree) => boolean
): Section[] {
  const exact = narrowSections(sections, query, hostHeaderKeys, headerTitlesOf, extraRowMatch)
  // An empty heading that matches is no hit, so it never blocks typo recovery for the rows.
  const typoQuery = exact.some((section) => section.data.length > 0)
    ? null
    : withNameSearchTypos(query)
  return typoQuery
    ? narrowSections(sections, typoQuery, hostHeaderKeys, headerTitlesOf, extraRowMatch)
    : exact
}

function narrowSections(
  sections: readonly Section[],
  query: NameSearchQuery,
  hostHeaderKeys: ReadonlySet<string>,
  headerTitlesOf: (section: Section) => readonly string[],
  extraRowMatch: ((worktree: Worktree) => boolean) | undefined
): Section[] {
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
    const headerTitles = isAllLane(section)
      ? headerTitlesOf(section).filter((title) => title !== section.title)
      : headerTitlesOf(section)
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
      return matchesRow(item, query, headerTitles)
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
      const matchedByTitle = nameSearchMatches(query, [section.title])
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
    const matchedByTitle =
      inMatchedAncestor() || (!isAllLane(section) && nameSearchMatches(query, [section.title]))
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
