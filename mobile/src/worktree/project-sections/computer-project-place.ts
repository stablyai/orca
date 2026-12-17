// Which project section a computer's repo lists under when several computers' rows share one list.
import { isRepoKeyedProjectId } from '../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { ServedProjectSections } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectGroupingIndex
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
import { getRepoIdFromWorktreeId } from '../../../../src/shared/worktree/id'
import type { HomeAgentEntry } from '../catalog/home-worktree-info'
import type { SectionRepo } from '../workspace-list/workspace-list-types'

/** One computer's project catalog, as the shared grouping reads it. */
export type ComputerProjectCatalog = {
  repoMap: ReadonlyMap<string, SectionRepo>
  index: ProjectGroupingIndex | null
  /** Each repo's place in the sidebar's header order, when the user orders projects by hand. */
  repoRank: ReadonlyMap<string, number> | null
}

const catalogBySections = new WeakMap<ServedProjectSections, ComputerProjectCatalog>()

/** Cached per served catalog, so an unchanged read keeps its index. */
export function computerProjectCatalog(sections: ServedProjectSections): ComputerProjectCatalog {
  const cached = catalogBySections.get(sections)
  if (cached) {
    return cached
  }
  const catalog = {
    repoMap: new Map(sections.repos.map((repo) => [repo.id, repo])),
    index: buildProjectGroupingIndex({
      projects: sections.projects,
      projectHostSetups: sections.setups
    }),
    // Served repos come in the sidebar's header order; a Recent order is the rows' own activity.
    repoRank:
      sections.projectOrderBy === 'manual'
        ? new Map(sections.repos.map((repo, rank) => [repo.id, rank]))
        : null
  }
  catalogBySections.set(sections, catalog)
  return catalog
}

export type ComputerProjectPlace = {
  key: string
  label: string
  /** The same project on every computer, so the section may hold several computers' rows. */
  shared: boolean
}

/**
 * A repo's section: a project keyed by its remote identity is the same on every computer, so it merges;
 * a host-local project, a checkout split off on its own or a repo outside any project stays per computer.
 */
export function computerProjectPlace(
  scope: string,
  repoId: string,
  fallbackLabel: string,
  catalog: ComputerProjectCatalog | undefined
): ComputerProjectPlace {
  if (!catalog) {
    return { key: `${scope}|repo:${repoId}`, label: fallbackLabel, shared: false }
  }
  const grouping = getProjectGroupingForRepo(repoId, catalog.repoMap, catalog.index)
  const shared =
    grouping.projectId !== undefined &&
    !isRepoKeyedProjectId(grouping.projectId) &&
    grouping.key === `project:${grouping.projectId}`
  return {
    key: shared ? grouping.key : `${scope}|${grouping.key}`,
    label: grouping.repo || grouping.projectId ? grouping.label : fallbackLabel,
    shared
  }
}

/** An agent's project section; a relayed host's repo ids are its own, so they scope apart. */
export function agentProjectPlace(
  hostId: string,
  entry: Pick<HomeAgentEntry, 'worktreeId' | 'repoId' | 'repo' | 'workspaceName' | 'executionHost'>,
  catalog: ComputerProjectCatalog | undefined
): ComputerProjectPlace {
  return computerProjectPlace(
    entry.executionHost ? `${hostId}:${entry.executionHost.id}` : hostId,
    entry.repoId || getRepoIdFromWorktreeId(entry.worktreeId),
    entry.repo || entry.workspaceName,
    catalog
  )
}
