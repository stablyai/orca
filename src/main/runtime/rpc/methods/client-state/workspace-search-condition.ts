import { isDeepStrictEqual } from 'node:util'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import { resolveVisibleWorkspaceHostIds } from '#shared/workspace-view/workspace-host-visibility'
import { applyInheritedProjectGroups } from '#shared/project/groups/project-group-inheritance'
import {
  folderWorkspaceRepoId,
  getFolderWorkspaceHostIdentity,
  projectGroupIdFromRepoId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  workspaceSearchProject,
  workspaceSearchRowFlags
} from '#shared/workspace-view/workspace-view-ui-fields'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { WorkspaceSearchServer } from '../../../mobile-desktop-relay/mobile-relay-host-catalog'
import { pendingWorktreeRemovals } from '../../../../workspaces/removal/worktree-removal-table'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { readMobileProjectSectionsWithWindow } from '../../../sidebar-inputs/catalog/mobile-project-sections-snapshot'
import type { WorkspaceSearchSnapshot } from '#shared/rpc-contract/client-ui/client-ui-params'
import { buildPairedServerActivityFacts } from '#shared/sidebar-list/feed-facts/paired-server-activity-facts'
import { isIdleWorkspaceActivity } from '#shared/sidebar-list/feed-facts/workspace-activity-facts'
import type { RpcContext } from '../../core'

type SearchRepo = Pick<
  Repo,
  'id' | 'connectionId' | 'executionHostId' | 'hiddenAt' | 'displayName' | 'projectGroupId'
>

function liveWindowCatalog({ runtime }: RpcContext) {
  if (runtime.parts.sidebar.pairedServerRows) {
    return null
  }
  const { catalog, windowId } = readMobileProjectSectionsWithWindow()
  return runtime.parts.window.isAuthoritativeWindowLive(windowId) ? catalog : null
}

function publishedServerCatalog(
  context: RpcContext,
  servers: readonly WorkspaceSearchServer[],
  own: Repo[]
) {
  const live = liveWindowCatalog(context)
  if (live) {
    return live
  }
  // Mirror the sidebar's fold. An ungrouped copy on a server can inherit a
  // group from the local project or from a previously adopted server.
  let repos = own
  for (const { catalog } of servers) {
    if (catalog) {
      repos = repos.concat(applyInheritedProjectGroups(repos, catalog.repos))
    }
  }
  return {
    repos,
    unconfirmedGroupHosts: undefined,
    unconfirmedMembershipHosts: undefined,
    projectGroups: servers.flatMap(({ catalog }) => catalog?.projectGroups ?? [])
  }
}

/** A server's current projects; null when no current list can rule a project out. */
function currentServerRepos(
  context: RpcContext,
  { hostId, catalog }: WorkspaceSearchServer
): readonly Pick<Repo, 'id'>[] | null {
  const live = liveWindowCatalog(context)
  if (!live) {
    return catalog?.repos ?? null
  }
  if (live.unconfirmedMembershipHosts?.includes(hostId)) {
    return null
  }
  // A newly paired host has no window entries until its first catalog arrives.
  // While its rows are also pending, absence cannot establish an empty heading.
  const repos = live.repos.filter((repo) => repo.executionHostId === hostId)
  return repos.length ? repos : null
}

function projectsStillVisible(
  context: RpcContext,
  { projects }: WorkspaceSearchSnapshot,
  servers: readonly WorkspaceSearchServer[]
): boolean {
  if (!projects.length) {
    return true
  }
  const { runtime } = context
  const own = runtime.parts.catalog
    .listVisibleRepos()
    .filter((repo) => !repo.executionHostId?.startsWith('runtime:'))
  const published = projects.some((project) => project.hostId.startsWith('runtime:'))
    ? publishedServerCatalog(context, servers, own)
    : null
  const visible = new Map<string, SearchRepo>()
  for (const repo of own) {
    if (!isRepoHiddenFromProjects(repo)) {
      visible.set(getRepoHostIdentity(repo), repo)
    }
  }
  for (const repo of published?.repos ?? []) {
    if (repo.executionHostId?.startsWith('runtime:') && !isRepoHiddenFromProjects(repo)) {
      visible.set(getRepoHostIdentity(repo), repo)
    }
  }
  return projects.every(({ repoId, hostId, displayName, groups, direct }) => {
    const groupById = (id: string) =>
      runtime.parts.host.requireStore().getProjectGroup(id) ??
      (hostId.startsWith('runtime:')
        ? published?.projectGroups?.find((group) => group.id === id)
        : undefined)
    const groupId = projectGroupIdFromRepoId(repoId)
    const folder = groupId && groupById(groupId)
    const repo = folder
      ? { displayName: folder.name, projectGroupId: folder.id }
      : visible.get(getRepoHostIdentityForParts(repoId, hostId))
    if (!repo) {
      return false
    }
    // A worktree may still be listed after the repo was hidden. Only the
    // repo catalog confirms project visibility, even for a direct name hit.
    if (!groupId && published?.unconfirmedMembershipHosts?.includes(hostId)) {
      return false
    }
    if (direct) {
      return repo.displayName === displayName
    }
    for (const { id } of groups) {
      const source = groupById(id)?.executionHostId
      if (
        source?.startsWith('runtime:') &&
        (published?.unconfirmedGroupHosts?.includes(source) ||
          servers.some(
            (server) =>
              server.hostId === source && (!server.rows || server.catalog?.groupsUnconfirmed)
          ))
      ) {
        return false
      }
    }
    const current = workspaceSearchProject(repo, groupById)
    return current.displayName === displayName && isDeepStrictEqual(current.groups, groups)
  })
}

function activityReader({ runtime }: RpcContext, { worktrees }: WorkspaceSearchSnapshot) {
  const { sidebarFacts, pairedServerRows } = runtime.parts.sidebar
  if (!sidebarFacts || !worktrees.some((row) => row.active !== undefined)) {
    return (key: string) => runtime.parts.overview.workspaceSearchActivity(key)
  }
  const local = sidebarFacts.getWorkspaceActivityFacts().facts
  const retained = new Set<string>(sidebarFacts.getSidebarTemporalSnapshot().retention?.retainedIds)
  const paired =
    pairedServerRows &&
    worktrees.some((row) => row.active !== undefined && row.key.startsWith('runtime:'))
      ? buildPairedServerActivityFacts(pairedServerRows.workspaceSearchFeedRows(), (host) =>
          runtime.parts.host.requireStore().getWorkspaceSession(host)
        )
      : null
  return (key: string) => {
    const host = getExecutionHostIdFromWorktreeHostIdentity(key)
    const id = getWorktreeIdFromHostIdentity(key)
    if (!host || !id) {
      return undefined
    }
    const facts = host.startsWith('runtime:')
      ? paired?.[composeWorktreeHostIdentity(host, id)]
      : local[id]
    return retained.has(key) || (!!facts && !isIdleWorkspaceActivity(facts))
  }
}

function selectedHosts({ filters }: WorkspaceSearchSnapshot) {
  return resolveVisibleWorkspaceHostIds(filters.visibleWorkspaceHostIds, filters.workspaceHostScope)
}

export function workspaceSearchNeedsServers(snapshot: WorkspaceSearchSnapshot): boolean {
  if (
    snapshot.projects.some(({ hostId }) => hostId.startsWith('runtime:')) ||
    snapshot.worktrees.some(({ key }) => key.startsWith('runtime:'))
  ) {
    return true
  }
  if (snapshot.headingAt || !snapshot.projects.some((project) => project.empty)) {
    return false
  }
  const hosts = selectedHosts(snapshot)
  return !hosts || hosts.some((host) => host.startsWith('runtime:'))
}

export function workspaceMatchesStillPresent(
  context: RpcContext,
  snapshot: WorkspaceSearchSnapshot,
  servers: readonly WorkspaceSearchServer[]
): boolean {
  // Feed headings also depend on other rows (e.g. the last other host),
  // PR state and custom status labels. Check the version that supplied them.
  if (
    snapshot.headingAt &&
    !context.runtime.parts.sidebar.sidebarInputsFeed?.isCurrent(snapshot.headingAt)
  ) {
    return false
  }
  if (!projectsStillVisible(context, snapshot, servers)) {
    return false
  }
  const { runtime } = context
  const { worktrees, projects, filters } = snapshot
  const activity = activityReader(context, snapshot)
  const { workspaceRows } = runtime.parts.sidebar
  const confirmed = workspaceRows?.confirmedRows()
  const rows = confirmed?.rows
  // The Git cache includes rows excluded by worktree.ps, e.g. after an
  // external-worktree visibility change. Re-evaluate that filter once per write.
  const { catalog } = runtime.parts
  const snapshotRows = workspaceRows ? null : catalog.resolvedWorktrees.peek()
  const visibleRows = snapshotRows
    ? new Set(catalog.visibleResolvedWorktreeSnapshot(snapshotRows).worktrees)
    : null
  // A failed or timed-out scan still lists its repo's last rows. They prove neither presence nor absence.
  const scanned = (confirmed ?? snapshotRows)?.scannedRepoKeys
  const unverified = scanned
    ? catalog
        .listVisibleRepos()
        .filter(
          (repo) =>
            !isFolderRepo(repo) &&
            !getRepoExecutionHostId(repo).startsWith('runtime:') &&
            !scanned.has(getRepoHostIdentity(repo))
        )
    : []
  const remote = new Map<string, NonNullable<WorkspaceSearchServer['rows']>[number]>()
  // An empty project heading stops being a match as soon as a row replaces it.
  // A missing or refreshing list cannot establish emptiness.
  const headings = projects.filter((project) => project.empty)
  if (headings.length) {
    const emptyHosts = new Set(headings.map((project) => project.hostId))
    // Legacy placeholders are keyed by repo ID across all selected computers.
    // A new row can displace a different host's heading without matching the query.
    const selected = snapshot.headingAt ? [...emptyHosts] : selectedHosts(snapshot)
    const included = selected && new Set<string>(selected)
    const identity = (repoId: string, hostId: string) =>
      snapshot.headingAt ? getRepoHostIdentityForParts(repoId, hostId) : repoId
    const empty = new Set(headings.map(({ repoId, hostId }) => identity(repoId, hostId)))
    // A grouped feed heading can be empty because Bots list its rows. Only
    // exempt the exact rows this confirmation also checks individually below.
    const checked =
      snapshot.headingAt && worktrees.length ? new Set(worktrees.map(({ key }) => key)) : null
    const occupied = (repoId: string, hostId: string, id: unknown) => {
      if ((included && !included.has(hostId)) || !empty.has(identity(repoId, hostId))) {
        return false
      }
      if (!checked || typeof id !== 'string') {
        return true
      }
      const host = normalizeExecutionHostId(hostId)
      return !host || !checked.has(composeWorktreeHostIdentity(host, id))
    }
    for (const hostId of emptyHosts) {
      if (included && !included.has(hostId)) {
        return false
      }
      if (
        hostId.startsWith('runtime:') &&
        !servers.some((server) => server.hostId === hostId && server.rows)
      ) {
        return false
      }
    }
    if (!selected || selected.some((host) => !host.startsWith('runtime:'))) {
      const current = workspaceRows ? rows && Object.values(rows) : visibleRows && [...visibleRows]
      if (
        !current ||
        unverified.some((repo) => occupied(repo.id, getRepoExecutionHostId(repo), undefined)) ||
        current.some(
          (row) =>
            !row.removing &&
            !row.isArchived &&
            occupied(
              row.repoId,
              ('identity' in row && row.identity?.executionHostId) || row.hostId || 'local',
              row.id
            )
        )
      ) {
        return false
      }
    }
    for (const server of servers) {
      if (included && !included.has(server.hostId)) {
        continue
      }
      if (
        server.rows?.some(
          (row) =>
            !row.removing &&
            !row.isArchived &&
            (typeof row.repoId !== 'string' || occupied(row.repoId, server.hostId, row.worktreeId))
        )
      ) {
        return false
      }
      // Unread rows can already fill the heading, but only on a server that may have the project.
      if (server.rowsPending) {
        const repos = currentServerRepos(context, server)
        if (!repos || repos.some((repo) => occupied(repo.id, server.hostId, undefined))) {
          return false
        }
      }
    }
  }
  for (const server of servers) {
    for (const row of server.rows ?? []) {
      if (!row.removing && row.isArchived !== true && typeof row.worktreeId === 'string') {
        remote.set(composeWorktreeHostIdentity(server.hostId, row.worktreeId), row)
      }
    }
  }
  return worktrees.every(
    ({ key, repoId, branch, displayName, instanceId, relay, active, pinned }) => {
      if (active !== undefined && activity(key) !== active) {
        return false
      }
      const same = (row: Readonly<Record<string, unknown>>) =>
        row.repoId === repoId &&
        row.branch === branch &&
        row.displayName === displayName &&
        (pinned === undefined || pinned === (row.isPinned === true))
      const host = getExecutionHostIdFromWorktreeHostIdentity(key)
      const id = getWorktreeIdFromHostIdentity(key)
      if (!host || !id || composeWorktreeHostIdentity(host, id) !== key) {
        return false
      }
      if (host.startsWith('runtime:')) {
        const row = remote.get(key)
        return (
          !!row &&
          same(row) &&
          row.worktreeInstanceId === instanceId &&
          (!relay ||
            ((row.repo === undefined || row.repo === relay.repo) &&
              isDeepStrictEqual(workspaceSearchRowFlags(row, filters), relay.flags)))
        )
      }
      if (host === 'local' && pendingWorktreeRemovals.has(id)) {
        return false
      }
      // A feed can still hold a folder row after its group disappears. worktree.ps
      // lists folders separately from the per-repository Git scans.
      const scope = parseWorkspaceKey(id)
      if (scope?.type === 'folder') {
        const folder = runtime.getVisibleFolderWorkspace(scope.folderWorkspaceId)
        if (
          !folder ||
          folder.isArchived ||
          getFolderWorkspaceHostIdentity(folder) !== key ||
          folderWorkspaceRepoId(folder.projectGroupId) !== repoId ||
          !runtime.parts.host.requireStore().getProjectGroup(folder.projectGroupId)
        ) {
          return false
        }
        if (!workspaceRows) {
          return folder.name === displayName
        }
      }
      if (unverified.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === host)) {
        return false
      }
      if (workspaceRows) {
        // A legacy local row can have an unqualified key. Its published owner still has to match.
        const row =
          rows?.[key] ??
          (host === 'local' ? rows?.[composeWorktreeHostIdentity(undefined, id)] : undefined)
        return (
          row?.hostId === host &&
          !row.removing &&
          !row.isArchived &&
          same(row) &&
          row.instanceId === instanceId
        )
      }
      const row = catalog.resolvedWorktrees.lookup(host, id)
      return (
        !!row &&
        !!visibleRows?.has(row) &&
        !row.removing &&
        !row.isArchived &&
        same(row) &&
        row.instanceId === instanceId
      )
    }
  )
}
