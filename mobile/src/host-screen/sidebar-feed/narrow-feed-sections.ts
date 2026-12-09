import type { Section, Worktree } from '../../worktree/workspace-list/workspace-list-types'

function matchesSearch(
  row: Worktree,
  query: string,
  extraRowMatch?: (worktree: Worktree) => boolean
): boolean {
  return (
    row.displayName.toLowerCase().includes(query) ||
    row.branch.toLowerCase().includes(query) ||
    row.repo.toLowerCase().includes(query) ||
    extraRowMatch?.(row) === true
  )
}

/** Narrow feed sections to `query` while preserving enclosing host and project-group headers. */
export function narrowFeedSections(
  sections: readonly Section[],
  query: string,
  hostHeaderKeys: ReadonlySet<string>,
  extraRowMatch?: (worktree: Worktree) => boolean
): Section[] {
  const result: Section[] = []
  type HostFrame = { section: Section; emitted: boolean; matchedByTitle: boolean; rowCount: number }
  type GroupFrame = {
    section: Section
    depth: number
    emitted: boolean
    matchedByTitle: boolean
    itemCount: number
  }
  let currentHost: HostFrame | null = null
  const groupStack: GroupFrame[] = []

  const inMatchedAncestor = (): boolean =>
    (currentHost?.matchedByTitle ?? false) || groupStack.some((frame) => frame.matchedByTitle)

  const emitPendingAncestors = (): void => {
    if (currentHost && !currentHost.emitted) {
      currentHost.emitted = true
      result.push(currentHost.section)
    }
    for (const frame of groupStack) {
      if (!frame.emitted) {
        frame.emitted = true
        result.push(frame.section)
      }
    }
  }

  const recordMatch = (rowDelta: number, groupCountDelta: number): void => {
    if (currentHost && !currentHost.matchedByTitle) {
      currentHost.rowCount += rowDelta
      currentHost.section.count = currentHost.rowCount
    }
    for (const frame of groupStack) {
      if (!frame.matchedByTitle) {
        frame.itemCount += groupCountDelta
        frame.section.count = frame.itemCount
      }
    }
  }

  for (const section of sections) {
    if (hostHeaderKeys.has(section.key)) {
      groupStack.length = 0
      const matchedByTitle = section.title.toLowerCase().includes(query)
      const data = matchedByTitle
        ? section.data
        : section.data.filter((item) => matchesSearch(item.row, query, extraRowMatch))
      currentHost = {
        section: matchedByTitle
          ? { ...section }
          : { ...section, data, count: data.length, pendingCreations: undefined },
        emitted: false,
        matchedByTitle,
        rowCount: data.length
      }
      if (matchedByTitle || data.length > 0) {
        currentHost.emitted = true
        result.push(currentHost.section)
      }
      continue
    }
    if (section.isProjectGroup) {
      const depth = section.projectGroupDepth ?? 0
      while (groupStack.length > 0 && groupStack[groupStack.length - 1].depth >= depth) {
        groupStack.pop()
      }
      const matchedByTitle = inMatchedAncestor() || section.title.toLowerCase().includes(query)
      const data = matchedByTitle
        ? section.data
        : section.data.filter((item) => matchesSearch(item.row, query, extraRowMatch))
      const folderCount = data.filter(
        (item) => item.row.workspaceKind === 'folder-workspace'
      ).length
      const frame: GroupFrame = {
        section: matchedByTitle
          ? { ...section }
          : { ...section, data, count: folderCount, pendingCreations: undefined },
        depth,
        emitted: false,
        matchedByTitle,
        itemCount: folderCount
      }
      if (matchedByTitle || data.length > 0) {
        emitPendingAncestors()
        recordMatch(data.length, folderCount)
        frame.emitted = true
        result.push(frame.section)
      }
      groupStack.push(frame)
      continue
    }
    const depth = section.projectGroupDepth ?? 0
    while (groupStack.length > 0 && groupStack[groupStack.length - 1].depth >= depth) {
      groupStack.pop()
    }
    if (inMatchedAncestor() || section.title.toLowerCase().includes(query)) {
      emitPendingAncestors()
      recordMatch(section.data.length, 1)
      result.push(section)
      continue
    }
    const data = section.data.filter((item) => matchesSearch(item.row, query, extraRowMatch))
    // Only matching rows: a creation has no name to match yet.
    if (data.length > 0) {
      emitPendingAncestors()
      recordMatch(data.length, 1)
      result.push({ ...section, data, count: data.length, pendingCreations: undefined })
    }
  }
  return result
}
