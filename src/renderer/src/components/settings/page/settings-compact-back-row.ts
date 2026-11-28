/**
 * Sub-pages (by `subPageKey`, e.g. `general:editor` or `mcp:<id>`) that draw their own visible back link at
 * the top opt out of the compact back row (design `hideCompactBack`). Below a 400px column their own link is
 * then the parent route; at 400px and wider the header crumb still shows, as in wide mode. None opts out today.
 */
export const SETTINGS_SUB_PAGES_HIDING_COMPACT_BACK: ReadonlySet<string> = new Set<string>()

/** Whether a compact sub-page renders the back row: on a sub-page that hasn't opted out. */
export function showsSettingsCompactBackRow(
  subPageKey: string | null,
  hiding: ReadonlySet<string> = SETTINGS_SUB_PAGES_HIDING_COMPACT_BACK
): boolean {
  return subPageKey !== null && !hiding.has(subPageKey)
}

/** The open sub-page's identity (not its title, which can arrive late), or null on a section's own page. */
export function settingsSubPageKey(
  activeSectionId: string,
  generalSubPage: string | null,
  mcpServerSubPageId: string | null,
  projectSubPage: string | null = null
): string | null {
  if (activeSectionId === 'general' && generalSubPage) {
    return `general:${generalSubPage}`
  }
  if (activeSectionId === 'mcp-servers' && mcpServerSubPageId) {
    return `mcp:${mcpServerSubPageId}`
  }
  if (activeSectionId.startsWith('repo-') && projectSubPage) {
    return `${activeSectionId}:${projectSubPage}`
  }
  return null
}
