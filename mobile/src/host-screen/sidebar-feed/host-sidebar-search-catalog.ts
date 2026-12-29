import {
  getRepoExecutionHostIdOrDefault,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  indexHiddenProjects,
  isRepoHiddenFromProjects
} from '../../../../src/shared/project/catalog/hidden-projects'
import { getRepoHostIdentityForParts } from '../../../../src/shared/repository/repo-host-identity'
import type { Repo } from '../../../../src/shared/repository/repo-types'
import { preferProjectSetups } from '../../../../src/shared/sidebar-list/catalog/empty-project-placeholder-repos'
import type { SidebarFeedCatalog } from '../../../../src/shared/sidebar-list/catalog/sidebar-feed-catalog'
import { buildFeedHostOptions } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import type { WorkspaceSearchSnapshot } from '../../../../src/shared/rpc-contract/client-ui/client-ui-params'
import type { SidebarFeedDomains } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-domains'
import type { SidebarFeedView } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-rows'
import { filterReposForVisibleHosts } from '../../../../src/shared/sidebar-list/hosts/host-filtering'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  isCheckoutScopedProjectSetup,
  type ProjectGroupingIndex
} from '../../../../src/shared/sidebar-list/sections/project-section-grouping'
import type { WorkspaceRow } from '../../../../src/shared/sidebar-list/feed-facts/workspace-rows'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../src/shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../src/shared/worktree/removal/removal-visibility'
import type { indexSearchHiddenAt } from '../../worktree/use-workspace-sections'
import type { ProjectGroupSearchScope } from '../../worktree/workspace-list/workspace-list-search'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'

type SharedPlaceholder = {
  last: number
  hasWorktrees: boolean
  occupied: boolean
  workspaceHosts?: Set<ExecutionHostId>
}

// Bots can take every workspace while the grouped project still draws its heading.
// Check those rows at write time without counting them as search results.
export function botRowsUnderHeadings(
  projects: ReadonlyMap<string, WorkspaceSearchSnapshot['projects'][number]>,
  feed: SidebarFeedDomains,
  listed: ReadonlySet<string>
) {
  const rows: WorkspaceSearchSnapshot['worktrees'] = []
  for (const key of listed) {
    const host = getExecutionHostIdFromWorktreeHostIdentity(key)
    const id = getWorktreeIdFromHostIdentity(key)
    if (!host || !id) {
      continue
    }
    const row = host.startsWith('runtime:')
      ? feed.pairedServerRows.get(key)
      : (feed.workspaces.get(composeWorktreeHostIdentity(host, id)) ??
        (host === LOCAL_EXECUTION_HOST_ID
          ? feed.workspaces.get(composeWorktreeHostIdentity(undefined, id))
          : undefined))
    if (
      !row ||
      row.isArchived ||
      row.removing ||
      ('hostId' in row ? row.hostId !== host || row.id !== id : row.worktreeId !== id)
    ) {
      continue
    }
    const project = projects.get(getRepoHostIdentityForParts(row.repoId, host))
    if (project?.empty && project.groups.length) {
      rows.push({
        key,
        repoId: row.repoId,
        branch: row.branch,
        displayName: row.displayName,
        instanceId: row.instanceId,
        pinned: row.isPinned
      })
    }
  }
  return rows
}

// Grouped projects can keep an empty header even when the feed has workspace records.
export function sharedPlaceholders(
  domains: SidebarFeedDomains,
  catalog: SidebarFeedCatalog,
  defaultHostId: ExecutionHostId,
  hosts: ReadonlySet<ExecutionHostId> | null,
  botListedIdentities: ReadonlySet<string>
) {
  const seen = new Set<string>()
  const shared = new Map<string, SharedPlaceholder>()
  for (const [index, repo] of catalog.repos.entries()) {
    if (seen.has(repo.id)) {
      shared.set(repo.id, { last: index, hasWorktrees: false, occupied: false })
    }
    seen.add(repo.id)
  }
  if (!shared.size) {
    return null
  }
  for (const row of domains.creations.values()) {
    shared.delete(row.repoId)
  }
  const hidden = indexHiddenProjects(catalog.repos, defaultHostId)
  for (const rows of [domains.workspaces, domains.pairedServerRows]) {
    for (const [key, row] of rows) {
      const candidate = shared.get(row.repoId)
      if (!candidate) {
        continue
      }
      const identity = 'key' in row ? row.key : key
      // Keep excluded registrations for unqualified local rows in the feed index.
      candidate.hasWorktrees = true
      const hostId =
        getExecutionHostIdFromWorktreeHostIdentity(identity) ??
        ('hostId' in row ? normalizeExecutionHostId(row.hostId) : undefined) ??
        LOCAL_EXECUTION_HOST_ID
      if (hosts && !hosts.has(hostId)) {
        continue
      }
      candidate.occupied = true
      if (
        !botListedIdentities.has(identity) &&
        !row.isArchived &&
        !isWorktreeRetiredByRemoval(row) &&
        !hidden.isRowHidden({ repoId: row.repoId, hostId })
      ) {
        candidate.workspaceHosts ??= new Set()
        candidate.workspaceHosts.add(hostId)
      }
    }
  }
  return shared
}

// A workspace can also replace another checkout's empty heading when their repo ids differ.
export function sharesProjectSection(
  domains: SidebarFeedDomains,
  catalog: SidebarFeedCatalog,
  defaultHostId: ExecutionHostId,
  hosts: ReadonlySet<ExecutionHostId> | null
): boolean {
  if (!domains.workspaces.size && !domains.pairedServerRows.size) {
    return false
  }
  const projects = buildProjectGroupingIndex(catalog.projectGrouping)
  if (!projects) {
    return false
  }
  const visible = filterReposForVisibleHosts(catalog.repos, hosts, defaultHostId)
  const repos = new Map(
    visible.filter((repo) => !isRepoHiddenFromProjects(repo)).map((repo) => [repo.id, repo])
  )
  const seen = new Set<string>()
  for (const id of repos.keys()) {
    const { key } = getProjectGroupingForRepo(id, repos, projects)
    if (seen.has(key)) {
      return true
    }
    seen.add(key)
  }
  return false
}

export function matchesSelectedHost(
  domains: SidebarFeedDomains,
  catalog: SidebarFeedCatalog,
  view: SidebarFeedView,
  query: string
): boolean {
  const selected = view.visibleWorkspaceHostIds
  if (!selected || selected.length < 2) {
    return false
  }
  const needle = toComposedSearchQuery(query)
  return buildFeedHostOptions(domains, catalog.repos, view).some(
    (host) =>
      selected.includes(host.id) && includesComposedSearchText(host.label.toLowerCase(), needle)
  )
}

type MatchingCopies = { byName: boolean; labels: Set<string> }

function confirmedProjectTitles(
  model: SidebarFeedCatalog['projectGrouping'],
  projects: ProjectGroupingIndex | null,
  visibleNames: ReadonlyMap<string, string>
) {
  const titled = new Set<string>()
  // A selected copy without workspaces can still supply the shared project title.
  for (const { repoId, hostId, projectId } of model.projectHostSetups) {
    const name = visibleNames.get(getRepoHostIdentityForParts(repoId, hostId))
    if (name && name === projects?.projectById.get(projectId)?.displayName) {
      titled.add(projectId)
    }
  }
  return titled
}

function groupSearchCopies(
  model: SidebarFeedCatalog['projectGrouping'],
  chosen: ReadonlyMap<string, Repo>,
  groupedPlaceholderRepos: ReadonlyMap<string, Repo>,
  matches: ReadonlyMap<string, MatchingCopies>,
  scope: ProjectGroupSearchScope,
  visibleNames: ReadonlyMap<string, string>,
  shared: ReadonlyMap<string, SharedPlaceholder>
) {
  const { grouping, selected } = preferProjectSetups(model, chosen)
  const names = new Set<string>()
  const workspaceLabels = new Map<string, string>()
  if (matches.size) {
    const projects = buildProjectGroupingIndex(grouping)
    // Preserve the feed's path qualifiers for same-named projects unless the title is wrong.
    const plannedName = (id: string) => getProjectGroupingForRepo(id, chosen, projects).label
    const titled = confirmedProjectTitles(model, projects, visibleNames)
    // The feed repeats a heading for each host but shares its label by bare repo id.
    // Match each host's workspaces against their own checkout or shared project name.
    for (const setup of model.projectHostSetups) {
      const { repoId, hostId, projectId } = setup
      const workspace = shared.get(repoId)?.workspaceHosts?.has(hostId)
      const grouped = groupedPlaceholderRepos.get(repoId)
      if (!projects || (!workspace && grouped?.executionHostId !== hostId)) {
        continue
      }
      const key = getRepoHostIdentityForParts(repoId, hostId)
      const title = projects.projectById.get(projectId)?.displayName
      const fromOtherCopy =
        title && !titled.has(projectId) && matches.get(repoId)?.labels.has(title)
      const own = visibleNames.get(key) ?? setup.displayName
      // A different project with the same repo id can lend its title to the grouped copy.
      if (
        grouped?.executionHostId === hostId &&
        title &&
        title !== own &&
        (fromOtherCopy || (!workspace && scope.matchesRepoName(grouped)))
      ) {
        names.add(repoId)
      }
      const label =
        !title || fromOtherCopy || isCheckoutScopedProjectSetup(setup, projects) ? own : title
      if (workspace && label !== plannedName(repoId)) {
        workspaceLabels.set(key, label)
      }
    }
    // Only discard a shared label when the match came from an unavailable copy.
    for (const [id, { byName, labels }] of matches) {
      if (shared.get(id)?.workspaceHosts) {
        continue
      }
      const repo = chosen.get(id)
      const project = selected.get(id)
      const label = project && projects?.projectById.get(project)?.displayName
      const alias = project && !titled.has(project) && (byName || (label && labels.has(label)))
      if (repo && (scope.matchesRepoName(repo) || alias) && repo.displayName !== plannedName(id)) {
        names.add(id)
      }
    }
  }
  return { grouping, names, workspaceLabels }
}

export function searchFeedCatalog(
  shared: ReadonlyMap<string, SharedPlaceholder>,
  catalog: SidebarFeedCatalog,
  view: SidebarFeedView,
  hosts: ReadonlySet<ExecutionHostId> | null,
  scope: ProjectGroupSearchScope,
  hiddenAt: ReturnType<typeof indexSearchHiddenAt>,
  allowUnconfirmed: boolean,
  selectedFallbacks?: ReadonlySet<string>
) {
  const chosen = new Map<string, Repo>()
  const groupedPlaceholderRepos = new Map<string, Repo>()
  const placeholders = (id: string) =>
    shared.get(id)?.workspaceHosts ? groupedPlaceholderRepos : chosen
  const fallback = new Map<string, Repo>()
  const matchedNames = new Map<string, MatchingCopies>()
  const matches = (repo: Repo) =>
    scope.matchesRepoName(repo) ||
    (repo.projectGroupId != null && scope.matchedGroupIds.has(repo.projectGroupId))
  const repos = catalog.repos.map((repo) => {
    const candidate = shared.get(repo.id)
    if (!candidate) {
      return repo
    }
    if (candidate.workspaceHosts || matches(repo)) {
      const hit = matchedNames.get(repo.id) ?? { byName: false, labels: new Set<string>() }
      hit.byName ||= scope.matchesRepoName(repo)
      hit.labels.add(repo.displayName)
      matchedNames.set(repo.id, hit)
    }
    const executionHostId = getRepoExecutionHostIdOrDefault(repo, view.defaultHostId)
    const stamp =
      allowUnconfirmed || candidate.workspaceHosts?.has(executionHostId)
        ? repo.hiddenAt
        : (repo.hiddenAt ?? hiddenAt(repo, executionHostId))
    return { ...repo, executionHostId, hiddenAt: stamp }
  })
  const visibleNames = new Map<string, string>()
  for (const repo of filterReposForVisibleHosts(repos, hosts, view.defaultHostId)) {
    if (isRepoHiddenFromProjects(repo)) {
      continue
    }
    const host = getRepoExecutionHostIdOrDefault(repo, view.defaultHostId)
    const unconfirmed = hiddenAt(repo, host) !== undefined
    if (!unconfirmed) {
      visibleNames.set(getRepoHostIdentityForParts(repo.id, host), repo.displayName)
    }
    const candidate = shared.get(repo.id)
    // A workspace owner supplies the populated heading. Only a grouped registration
    // can keep an empty heading after all the workspaces have been filtered out.
    const owner = candidate?.workspaceHosts?.has(host)
    if (owner) {
      chosen.set(repo.id, repo)
    }
    if (!candidate || (candidate.occupied && repo.projectGroupId == null)) {
      continue
    }
    const copies = allowUnconfirmed && unconfirmed ? fallback : placeholders(repo.id)
    const current = copies.get(repo.id)
    if (!current || matches(repo) || (owner && !matches(current))) {
      copies.set(repo.id, repo)
    }
  }
  const fallbackIds = new Set<string>()
  const matchingFallbacks = new Map<string, Repo>()
  for (const [id, repo] of fallback) {
    const copies = placeholders(id)
    const current = copies.get(id)
    if (matches(repo) && (!current || !matches(current))) {
      matchingFallbacks.set(id, repo)
    }
    // Only the planned rows tell us whether the other copy has a matching host header.
    if (!current || selectedFallbacks?.has(id)) {
      copies.set(id, repo)
      fallbackIds.add(id)
    }
  }
  // Grouping uses the last registration. Keep the others so their hidden rows stay hidden.
  for (const [index, repo] of repos.entries()) {
    const candidate = shared.get(repo.id)
    if (candidate?.hasWorktrees && index < candidate.last && chosen.get(repo.id) === repo) {
      repos[index] = repos[candidate.last]
      repos[candidate.last] = repo
    }
  }
  const { grouping, names, workspaceLabels } = groupSearchCopies(
    catalog.projectGrouping,
    chosen,
    groupedPlaceholderRepos,
    matchedNames,
    scope,
    visibleNames,
    shared
  )
  return {
    names,
    workspaceLabels,
    groupedPlaceholderRepos,
    fallbackIds,
    matchingFallbacks,
    isFallback: (repo: SectionRepo) => fallback.has(repo.id) && hiddenAt(repo) !== undefined,
    catalog: {
      ...catalog,
      repos: repos.filter(
        (repo) =>
          !chosen.has(repo.id) || chosen.get(repo.id) === repo || shared.get(repo.id)?.hasWorktrees
      ),
      projectGrouping: grouping
    }
  }
}

type LocalSearchRow = {
  key: HostScopedWorktreeKey
  row: WorkspaceRow
  name: string
  branch: string
}

// The feed replaces the workspace map on edits. Reuse only row facts across queries;
// project membership, labels and filters can change independently of that map.
const localRows = new WeakMap<SidebarFeedDomains['workspaces'], LocalSearchRow[] | null>()

function localSearchRows(workspaces: SidebarFeedDomains['workspaces']) {
  const cached = localRows.get(workspaces)
  if (cached !== undefined) {
    return cached
  }
  const rows: LocalSearchRow[] = []
  for (const [key, row] of workspaces) {
    if (
      row.kind !== 'git' ||
      row.isPinned ||
      row.lineage ||
      row.crossStoreParent ||
      row.workspaceLineage ||
      row.hostId !== LOCAL_EXECUTION_HOST_ID ||
      key !== composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, row.id)
    ) {
      localRows.set(workspaces, null)
      return null
    }
    rows.push({ key, row, name: row.displayName.toLowerCase(), branch: row.branch.toLowerCase() })
  }
  localRows.set(workspaces, rows)
  return rows
}

/** For independent local rows, only a matching title can bring in a nonmatching workspace.
 * Keep the full feed when a header can be qualified, inherited or shared. The desktop
 * planner still decides which candidate rows survive the trial filters. */
export function localSearchCandidates(
  domains: SidebarFeedDomains,
  catalog: SidebarFeedCatalog,
  view: SidebarFeedView,
  query: string
): SidebarFeedDomains {
  if (
    view.groupBy !== 'repo' ||
    view.defaultHostId !== LOCAL_EXECUTION_HOST_ID ||
    domains.creations.size ||
    domains.pairedServerRows.size ||
    domains.pairedServerHosts.size ||
    catalog.projectGroups.length ||
    buildFeedHostOptions(domains, catalog.repos, view).length !== 1
  ) {
    return domains
  }
  const needle = toComposedSearchQuery(query)
  const matches = (text: string) => includesComposedSearchText(text.toLowerCase(), needle)
  const names = new Set<string>()
  const projects = buildProjectGroupingIndex(catalog.projectGrouping)
  const repos = new Map(catalog.repos.map((repo) => [repo.id, repo]))
  if (repos.size !== catalog.repos.length) {
    return domains
  }
  for (const repo of catalog.repos) {
    if (
      !repo.displayName ||
      matches(repo.displayName) ||
      names.has(repo.displayName) ||
      getProjectGroupingForRepo(repo.id, repos, projects).label !== repo.displayName ||
      getRepoExecutionHostIdOrDefault(repo, view.defaultHostId) !== LOCAL_EXECUTION_HOST_ID
    ) {
      return domains
    }
    names.add(repo.displayName)
  }
  const rows = localSearchRows(domains.workspaces)
  if (!rows) {
    return domains
  }
  const workspaces = new Map<HostScopedWorktreeKey, WorkspaceRow>()
  for (const { key, row, name, branch } of rows) {
    if (!repos.has(row.repoId)) {
      return domains
    }
    if (includesComposedSearchText(name, needle) || includesComposedSearchText(branch, needle)) {
      workspaces.set(key, row)
    }
  }
  return { ...domains, workspaces }
}
