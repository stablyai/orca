import {
  nameSearchMatches,
  withNameSearchTypos,
  type NameSearchQuery
} from '../../../../src/shared/palette-match/name-search-match'
import type { Section, WorkspaceListItem } from '../../worktree/workspace-list/workspace-list-types'

/**
 * The headers above a row (host, project or group) and the host the row itself shows join its
 * fields, so `buildserver invoicing` finds both.
 */
function matchesSearch(
  { row, view }: WorkspaceListItem,
  query: NameSearchQuery,
  headerTitles: readonly string[]
): boolean {
  return nameSearchMatches(query, [
    row.displayName,
    row.branch,
    row.repo,
    view.hostContextLabel,
    ...headerTitles
  ])
}

function narrowSections(
  sections: readonly Section[],
  query: NameSearchQuery,
  headerTitlesOf: (section: Section) => readonly string[]
): { sections: Section[]; rowCount: number } {
  let rowCount = 0
  const narrowed = sections.flatMap((section) => {
    if (nameSearchMatches(query, [section.title])) {
      rowCount += section.data.length
      return [section]
    }
    const titles = headerTitlesOf(section)
    const data = section.data.filter((item) => matchesSearch(item, query, titles))
    rowCount += data.length
    // Only matching rows: a creation has no name to match yet.
    return data.length > 0
      ? [{ ...section, data, count: data.length, pendingCreations: undefined }]
      : []
  })
  return { sections: narrowed, rowCount }
}

/** Sections narrowed to the query; typos get their turn only when no row matched exactly. */
export function narrowHostFeedSections(
  sections: readonly Section[],
  query: NameSearchQuery,
  headerTitlesOf: (section: Section) => readonly string[]
): Section[] {
  const narrowed = narrowSections(sections, query, headerTitlesOf)
  // An empty heading that matches is no hit, so it never blocks typo recovery for the rows.
  const typoQuery = narrowed.rowCount === 0 ? withNameSearchTypos(query) : null
  return (typoQuery ? narrowSections(sections, typoQuery, headerTitlesOf) : narrowed).sections
}
