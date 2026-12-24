import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import { indexHiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import { drawnHostBotSections } from '../../bots/host-bots-cap'
import type { HostBotSections } from '../../bots/host-bot-sections'
import type { WorkspaceSectionRepo } from '../../worktree/repositories/workspace-filter-repos'
import type { Section, SectionRepo } from '../../worktree/workspace-list/workspace-list-types'

export type HostListSections = {
  sections: Section[]
  rawSections: Section[]
  uniqueRepos: WorkspaceSectionRepo[]
  hiddenProjects: ReturnType<typeof indexHiddenProjects>
  repoById: ReadonlyMap<string, SectionRepo>
  collapsedGroups: Set<string>
  projectOrderBy: ProjectOrderBy
  /** A search's paused bots the Bot options hide, when they are its only bot matches. */
  pausedBotMatches?: number
  /** Lists those paused bots for this search. */
  showPausedBots?: () => void
  /** A search's unpinned bots the Pinned only filter hides, when nothing else matched. */
  pinnedOnlyHiddenBotMatches?: number
  /** Locally lifts the Pinned only filter on this phone so all bots appear. */
  showAllBots?: () => void
}

/** Merges the Bots section and its search recovery actions into the host workspace list sections. */
export function combineHostListSections(
  base: HostListSections,
  botSections: HostBotSections,
  showPausedBots: () => void,
  showAllBots: (() => void) | undefined,
  capBots: boolean,
  shownAll: boolean
): HostListSections {
  const recovery = {
    ...(botSections.pausedMatches
      ? { pausedBotMatches: botSections.pausedMatches, showPausedBots }
      : {}),
    ...(botSections.pinnedOnlyHiddenMatches && showAllBots
      ? { pinnedOnlyHiddenBotMatches: botSections.pinnedOnlyHiddenMatches, showAllBots }
      : {})
  }
  if (botSections.sections.length === 0) {
    return { ...base, ...recovery }
  }
  const drawn = drawnHostBotSections(botSections, capBots, shownAll)
  return {
    ...base,
    ...recovery,
    sections: [...drawn, ...base.sections],
    rawSections: [...botSections.sections, ...base.rawSections]
  }
}
