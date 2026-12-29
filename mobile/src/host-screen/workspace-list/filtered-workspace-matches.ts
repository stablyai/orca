import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import type { WorkspaceSearchSnapshot } from '../../../../src/shared/rpc-contract/client-ui/client-ui-params'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import { workspaceSearchProject } from '../../../../src/shared/workspace-view/workspace-view-ui-fields'
import { isIdleWorkspaceActivity } from '../../../../src/shared/sidebar-list/feed-facts/workspace-activity-facts'
import type { SidebarFeedDomains } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-domains'
import { isWorktreeActive } from '../../worktree/workspace-list/workspace-row-filtering'
import { groupedBy } from '../../../../src/shared/collections/grouped-by'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '../../../../src/shared/repository/repo-host-identity'
import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import { botRowsUnderHeadings } from '../sidebar-feed/host-sidebar-search-catalog'
import {
  changedWorkspaceRowFilters,
  NO_WORKSPACE_ROW_FILTERS,
  WORKSPACE_ROW_FILTER_KEYS
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { HiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import type { SearchRepoCatalog } from '../catalog/use-host-repo-metadata'
import type { HostRepoCatalogRow } from '../host-screen-reply-schema'
import type {
  FilterState,
  Section,
  SectionRepo,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import {
  rowFiltersForView,
  type MobileViewState
} from '../../worktree/workspace-list/workspace-view-settings'

export type PublishedProjects = {
  repos: ReadonlyMap<string, SectionRepo>
  retained?: boolean
  groups: readonly ProjectGroup[]
}
type Project = {
  repoId: string
  hostId: ExecutionHostId
  empty?: true
  direct?: true
} & ReturnType<typeof workspaceSearchProject>
type Matches = Map<string, { repoId: string; hostId: ExecutionHostId; row?: Worktree }>

// A cached row can still be displayed alongside a live match. Count it
// without using it to choose a filter change or authorize a write.
type Unverifiable = (hostId: ExecutionHostId, repoId: string, row?: Worktree) => boolean
type SearchHits = { ids: Matches; cached?: ReadonlySet<string> }

function matchIds(
  sections: Section[],
  repos: ReadonlyMap<string, readonly HostRepoCatalogRow[]>,
  catalog: SearchRepoCatalog,
  hiddenProjects: HiddenProjects,
  publishedProjects: PublishedProjects | null,
  feed: boolean,
  unverifiable?: Unverifiable,
  inherited?: ReadonlySet<string>
): SearchHits {
  const hidden = (id: string, hostId: ExecutionHostId) =>
    hiddenProjects.isRowHidden({ repoId: id, hostId }) ||
    repos
      .get(id)
      ?.some((repo) => typeof repo.hiddenAt === 'number' && getRepoExecutionHostId(repo) === hostId)
  // A removal can reach either catalog before worktree.ps. Only promise
  // rows the applicable live catalogs agree on, including the host.
  const registered = (id: string, hostId: ExecutionHostId, label?: string, row = false) => {
    const published = publishedProjects?.repos?.get(getRepoHostIdentityForParts(id, hostId))
    // A closed window still supplies headings, but cannot veto a current
    // local row independently confirmed by repo.list and worktree.ps.
    const retained = publishedProjects?.retained
    const listed = published && (label === undefined || published.displayName === label)
    if (hostId.startsWith('runtime:') || !catalog.confirmed) {
      return !!listed && !retained
    }
    if (publishedProjects?.repos && !(retained && row) && !listed) {
      return false
    }
    return repos
      .get(id)
      ?.some(
        (repo) =>
          getRepoExecutionHostId(repo) === hostId &&
          (label === undefined || repo.displayName === label)
      )
  }
  const ids: Matches = new Map()
  let cached: Set<string> | undefined
  const countOnly = (key: string, hostId: ExecutionHostId, repoId: string, row?: Worktree) => {
    if (
      !unverifiable?.(hostId, repoId, row) &&
      !(
        row &&
        inherited?.size &&
        inherited.has(composeWorktreeHostIdentity(row.hostId, row.worktreeId))
      )
    ) {
      return false
    }
    cached ??= new Set<string>()
    cached.add(key)
    return true
  }
  for (const section of sections) {
    // A folder child can leave a nonzero project count behind after its row moves.
    if (section.repo && section.data.length === 0 && (section.count ?? 0) === 0) {
      const hostId = getRepoExecutionHostId(section.repo)
      // Host headers can disappear when an unrelated row is filtered out.
      const key = `project:${hostId}|${section.collapseKey ?? section.key}`
      if (
        !hidden(section.repo.id, hostId) &&
        !countOnly(key, hostId, section.repo.id) &&
        registered(section.repo.id, hostId, section.repo.displayName)
      ) {
        ids.set(key, {
          repoId: section.repo.id,
          hostId
        })
      }
    }
    for (const { row } of section.data) {
      // A legacy row's local display fallback isn't proof that this host owns it.
      const copies = repos.get(row.repoId)
      const hostId =
        normalizeExecutionHostId(row.hostId) ??
        (catalog.ready && copies?.length === 1 ? getRepoExecutionHostId(copies[0]) : null)
      if (!hostId || hidden(row.repoId, hostId)) {
        continue
      }
      const key = composeWorktreeHostIdentity(hostId, row.worktreeId)
      if (countOnly(key, hostId, row.repoId, row)) {
        continue
      }
      if (row.workspaceKind === 'folder-workspace') {
        const groupId = projectGroupIdFromRepoId(row.repoId)
        const group = publishedProjects?.groups.find((item) => item.id === groupId)
        if (!group || (!feed && group.name !== row.repo)) {
          continue
        }
      } else if (
        !registered(
          row.repoId,
          hostId,
          feed || hostId.startsWith('runtime:') ? undefined : row.repo,
          true
        )
      ) {
        continue
      }
      ids.set(key, {
        repoId: row.repoId,
        hostId,
        row
      })
    }
  }
  return { ids, cached }
}

function includesAll(
  ids: Matches | ReadonlySet<string>,
  required: Matches | ReadonlySet<string>
): boolean {
  for (const id of required.keys()) {
    if (!ids.has(id)) {
      return false
    }
  }
  return true
}

type SearchPlan = SearchHits & { filters: Partial<FilterState> }
export type SearchFilterChange = {
  ids: ReadonlySet<string>
  cached?: ReadonlySet<string>
  projects: Project[]
  headingAt?: WorkspaceSearchSnapshot['headingAt']
  headingRows?: WorkspaceSearchSnapshot['worktrees']
  worktrees: { key: string; row: Worktree; relay: boolean; active?: boolean; pinned?: boolean }[]
  filters: Partial<FilterState>
}

type SearchIds = (filters: FilterState, visible?: Set<string>) => SearchHits

function matchingProjects(
  matches: Matches,
  published: PublishedProjects | null,
  fallback: ReadonlyMap<string, readonly HostRepoCatalogRow[]>,
  search: string,
  withoutGroupNames?: () => Matches
) {
  const query = toComposedSearchQuery(search.trim().toLowerCase())
  const matchesText = (value: string) => includesComposedSearchText(value.toLowerCase(), query)
  const projects = new Map<string, Project>()
  let needsHeading = false
  let independentMatches: Matches | undefined
  for (const [id, { repoId, hostId, row }] of matches) {
    const key = getRepoHostIdentityForParts(repoId, hostId)
    const folder = row?.workspaceKind === 'folder-workspace'
    const current = () =>
      fallback.get(repoId)?.find((candidate) => getRepoExecutionHostId(candidate) === hostId)
    const local = published?.retained && row && !folder ? current() : undefined
    const repo = folder
      ? { displayName: row.repo, projectGroupId: projectGroupIdFromRepoId(repoId) }
      : (published?.repos?.get(key) ?? local ?? current())
    if (repo) {
      const rowMatch = row && (matchesText(row.displayName) || matchesText(row.branch))
      const ownText =
        row && (rowMatch || (row.repo === (local ?? repo).displayName && matchesText(row.repo)))
      // The feed searches rendered headers. A shared project title can differ
      // from the registration, and a status label needs no project group.
      let independent = ownText ?? matchesText(repo.displayName)
      if (!ownText && withoutGroupNames) {
        needsHeading = true
        independentMatches ??= withoutGroupNames()
        const match = independentMatches.get(id)
        independent = match?.hostId === hostId && match.repoId === repoId
      }
      // A folder's repo label is its group name. Only its own row text
      // can be confirmed independently of that group's catalog.
      const direct =
        independent && (!folder || rowMatch) && (!projects.has(key) || projects.get(key)?.direct)
      projects.set(key, {
        ...(direct && { direct: true as const }),
        repoId,
        hostId,
        ...(!row && { empty: true as const }),
        ...workspaceSearchProject(direct && local ? local : repo, (id) =>
          published?.groups.find((group) => group.id === id)
        )
      })
    }
  }
  return { projects, needsHeading }
}

// Revealing a workspace can displace another host's only project and hide both host headings.
function hostHeadingChange(
  filters: FilterState,
  relaxed: FilterState,
  keys: readonly (keyof FilterState)[],
  searchIds: SearchIds
): SearchPlan {
  const rows = new Set<string>()
  const complete = searchIds(relaxed, rows)
  const all = complete.ids
  // Each active filter has one bit. Keep one filter at a time to see which rows need it cleared.
  const full = (1 << keys.length) - 1
  const trials = new Map([[full, complete]])
  const visible = keys.map((key, index) => {
    const kept = new Set<string>()
    trials.set(full ^ (1 << index), searchIds({ ...relaxed, [key]: filters[key] }, kept))
    return kept
  })
  let required = 0
  const needs = new Set<number>()
  for (const id of rows) {
    let mask = 0
    for (const [index, kept] of visible.entries()) {
      if (!kept.has(id)) {
        mask |= 1 << index
      }
    }
    if (all.has(id)) {
      required |= mask
    } else {
      needs.add(mask)
    }
  }
  // Empty projects can return without any workspace changing visibility.
  const project = keys.indexOf('filterRepoIds')
  if (project !== -1) {
    needs.add(1 << project)
  }
  // Several workspaces can match a heading together even if none match with all filters off.
  const plans = new Set([required])
  for (const need of needs) {
    for (const plan of plans) {
      plans.add(plan | need)
    }
  }
  let best = { ...complete, filters: changedWorkspaceRowFilters(filters, relaxed) }
  for (const plan of plans) {
    if (!plan || plan === full) {
      continue
    }
    const patch: Partial<FilterState> = {}
    for (const [index, key] of keys.entries()) {
      if (plan & (1 << index)) {
        Object.assign(patch, { [key]: relaxed[key] })
      }
    }
    const hit = trials.get(plan) ?? searchIds({ ...filters, ...patch })
    const { ids } = hit
    const smaller = Object.keys(patch).length < Object.keys(best.filters).length
    if (
      includesAll(ids, all) &&
      (ids.size > best.ids.size || (ids.size === best.ids.size && smaller))
    ) {
      best = { ...hit, filters: patch }
    }
  }
  return best
}

export function filteredWorkspaceMatches(
  view: MobileViewState,
  search: (
    filters: FilterState,
    visible?: Set<string>,
    ignoreGroupNames?: boolean,
    inherited?: Set<string>
  ) => Section[],
  catalog: SearchRepoCatalog,
  hiddenProjects: HiddenProjects,
  publishedProjects: PublishedProjects | null,
  hasGroupedCopies = false,
  searchesHost = false,
  unverifiable?: Unverifiable,
  feed?: SidebarFeedDomains,
  searchText = '',
  position?: WorkspaceSearchSnapshot['headingAt'],
  botListedIdentities?: ReadonlySet<string>
) {
  const filters = rowFiltersForView(view)
  // Search stays on the chosen computers. Older hosts enforce their own other-device policy.
  const relaxed = {
    ...NO_WORKSPACE_ROW_FILTERS,
    visibleHostIds: filters.visibleHostIds,
    alwaysShowDefaultBranchWorkspace: filters.alwaysShowDefaultBranchWorkspace,
    hideWorkspacesFromOtherDevices:
      view.sharesOtherClientFilter === true ? false : filters.hideWorkspacesFromOtherDevices
  }
  const patch = changedWorkspaceRowFilters(filters, relaxed)
  const keys = WORKSPACE_ROW_FILTER_KEYS.filter((key) => key in patch)
  if (keys.length === 0) {
    return null
  }
  // A hidden project can still have a child nested under a visible folder. Always use the
  // list's markers, and only supplement them with a confirmed repo.list.
  const repos = groupedBy(catalog.confirmed ? catalog.repos : [], (repo) => repo.id)
  const searchIds = (next: FilterState, visible?: Set<string>, ignoreGroupNames = false) => {
    const inherited = new Set<string>()
    return matchIds(
      search(next, visible, ignoreGroupNames, inherited),
      repos,
      catalog,
      hiddenProjects,
      publishedProjects,
      !!feed,
      unverifiable,
      inherited
    )
  }
  const shared = hasGroupedCopies && keys.length > 1
  const heading =
    shared && searchesHost ? hostHeadingChange(filters, relaxed, keys, searchIds) : null
  const all = heading ?? searchIds(relaxed)
  // A workspace can displace a matching project under the same section key.
  const canDisplace = shared && filters.filterRepoIds.length > 0
  function narrowChange(): SearchPlan {
    if (!all.ids.size) {
      return { ...searchIds({ ...filters, filterRepoIds: [] }), filters: { filterRepoIds: [] } }
    }
    let next = relaxed
    let hits = all
    for (const key of keys) {
      const candidate = { ...next, [key]: filters[key] }
      const found = searchIds(candidate)
      if ((canDisplace || found.ids.size === hits.ids.size) && includesAll(found.ids, hits.ids)) {
        next = candidate
        hits = found
      }
    }
    return { ...hits, filters: changedWorkspaceRowFilters(filters, next) }
  }
  // Keeping a filter can change which cached rows or empty projects will appear.
  const countCanChange = canDisplace || (keys.length > 1 && all.ids.size > 0 && !!all.cached)
  const planned = heading ?? (countCanChange ? narrowChange() : null)
  const { ids: matches, cached } = planned ?? all
  if (!matches.size) {
    return null
  }
  // Read the same activity as the displayed list, and only for a confirmation.
  function activity(hostId: ExecutionHostId, row: Worktree) {
    if (
      !filters.hideSleepingWorkspaces ||
      (row.isMainWorktree && filters.alwaysShowDefaultBranchWorkspace !== false)
    ) {
      return undefined
    }
    if (!feed) {
      return hostId.startsWith('runtime:') ? undefined : isWorktreeActive(row)
    }
    const key = composeWorktreeHostIdentity(hostId, row.worktreeId)
    const facts = feed.activity.get(key)
    return feed.retention?.retainedIds.includes(key) || (!!facts && !isIdleWorkspaceActivity(facts))
  }
  let prepared: SearchFilterChange | undefined
  function prepare(): SearchFilterChange {
    if (prepared) {
      return { ...prepared }
    }
    const change = planned?.filters ?? (keys.length === 1 ? patch : narrowChange().filters)
    // Only after Show, replay the same in-memory selection without group names.
    const { projects, needsHeading } = matchingProjects(
      matches,
      publishedProjects,
      repos,
      searchText,
      position ? () => searchIds({ ...filters, ...change }, undefined, true).ids : undefined
    )
    prepared = {
      ids: new Set(matches.keys()),
      cached,
      projects: [...projects.values()],
      headingAt: needsHeading ? position : undefined,
      headingRows:
        needsHeading && feed && botListedIdentities?.size
          ? botRowsUnderHeadings(projects, feed, botListedIdentities)
          : undefined,
      worktrees: [...matches].flatMap(([key, { row, hostId }]) =>
        row
          ? [
              {
                key,
                row,
                active: activity(hostId, row),
                // Only the feed searches section titles after placing pinned rows.
                pinned: feed ? row.isPinned === true : undefined,
                relay: !feed && hostId.startsWith('runtime:')
              }
            ]
          : []
      ),
      filters: change
    }
    // Each sheet has its own identity, even when a cancelled offer is reopened.
    return { ...prepared }
  }
  return {
    count: matches.size + (cached?.size ?? 0),
    prepare,
    isCurrent: (change: SearchFilterChange) => {
      if (change.ids === prepared?.ids) {
        return true
      }
      if (
        matches.size !== change.ids.size ||
        !includesAll(matches, change.ids) ||
        cached?.size !== change.cached?.size ||
        (cached && change.cached && !includesAll(cached, change.cached))
      ) {
        return false
      }
      const next = prepare()
      const projects = new Map(
        next.projects.map((project) => [
          getRepoHostIdentityForParts(project.repoId, project.hostId),
          project
        ])
      )
      return (
        next.headingAt?.generation === change.headingAt?.generation &&
        next.headingAt?.revision === change.headingAt?.revision &&
        JSON.stringify(next.headingRows) === JSON.stringify(change.headingRows) &&
        projects.size === change.projects.length &&
        change.worktrees.every(({ key, row, active, pinned }) => {
          const match = matches.get(key)
          const now = match?.row
          return (
            !!match &&
            !!now &&
            activity(match.hostId, now) === active &&
            (pinned === undefined || pinned === (now.isPinned === true)) &&
            now.worktreeInstanceId === row.worktreeInstanceId &&
            now?.branch === row.branch &&
            now?.displayName === row.displayName
          )
        }) &&
        change.projects.every(
          (project) =>
            JSON.stringify(
              projects.get(getRepoHostIdentityForParts(project.repoId, project.hostId))
            ) === JSON.stringify(project)
        ) &&
        JSON.stringify(change.filters) === JSON.stringify(next.filters)
      )
    }
  }
}
