import type { Section, Worktree } from '../../worktree/workspace-list/workspace-list-types'

const matchesRow = (row: Worktree, query: string, extra?: (w: Worktree) => boolean): boolean =>
  row.displayName.toLowerCase().includes(query) ||
  row.branch.toLowerCase().includes(query) ||
  row.repo.toLowerCase().includes(query) ||
  extra?.(row) === true

/** Narrow feed sections to `query` while preserving enclosing host and project-group headers. */
export function narrowFeedSections(
  sections: readonly Section[],
  query: string,
  hostHeaderKeys: ReadonlySet<string>,
  extraRowMatch?: (worktree: Worktree) => boolean
): Section[] {
  const result: Section[] = []
  type HostFrame = {
    section: Section
    emitted: boolean
    matchedByTitle: boolean
    matchedIds: Set<string>
  }
  type GroupFrame = {
    section: Section
    depth: number
    emitted: boolean
    matchedByTitle: boolean
    itemCount: number
  }
  let host: HostFrame | null = null
  const groups: GroupFrame[] = []
  const rowIdentity = (row: Worktree): string => `${row.hostId ?? ''}\0${row.worktreeId}`
  const inMatchedAncestor = (): boolean =>
    (host?.matchedByTitle ?? false) || groups.some((frame) => frame.matchedByTitle)
  const emitAncestors = (): void => {
    if (host && !host.emitted) {
      host.emitted = true
      result.push(host.section)
    }
    for (const frame of groups) {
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
    for (const frame of groups) {
      if (!frame.matchedByTitle) {
        frame.itemCount += groupDelta
        frame.section.count = frame.itemCount
      }
    }
  }

  const filterData = (section: Section, keepAll: boolean): Section['data'] =>
    keepAll
      ? section.data
      : section.data.filter((item) => matchesRow(item.row, query, extraRowMatch))
  const narrowedSection = (
    section: Section,
    keepAll: boolean,
    data: Section['data'],
    count: number
  ): Section =>
    keepAll ? { ...section } : { ...section, data, count, pendingCreations: undefined }

  for (const section of sections) {
    if (hostHeaderKeys.has(section.key)) {
      groups.length = 0
      const matchedByTitle = section.title.toLowerCase().includes(query)
      const data = filterData(section, matchedByTitle)
      const matchedIds = new Set(data.map((item) => rowIdentity(item.row)))
      host = {
        section: narrowedSection(section, matchedByTitle, data, matchedIds.size),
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
    while (groups.length > 0 && groups[groups.length - 1].depth >= depth) {
      groups.pop()
    }
    const matchedByTitle = inMatchedAncestor() || section.title.toLowerCase().includes(query)
    if (section.isProjectGroup) {
      const data = filterData(section, matchedByTitle)
      const folderCount = data.filter(
        (item) => item.row.workspaceKind === 'folder-workspace'
      ).length
      const frame: GroupFrame = {
        section: narrowedSection(section, matchedByTitle, data, folderCount),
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
      result.push(matchedByTitle ? section : narrowedSection(section, false, data, data.length))
    }
  }
  return result
}
