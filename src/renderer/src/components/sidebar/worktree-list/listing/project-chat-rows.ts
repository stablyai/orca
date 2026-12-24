import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { agentRowFields } from '../../workspace-card/activity/worktree-agent-host-ownership'
import { useShowsProjectChats } from './use-shows-project-chats'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-identity'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { createPoppedOutOwnershipFilter } from '#shared/sidebar-list/windows/popped-out-workspace-filter'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import {
  isSingleHostProjectHeader,
  type GroupHeaderRow,
  type ProjectChatsRow
} from '#shared/sidebar-list/row-types'
import type { Repo } from '#shared/repository/repo-types'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { indexHiddenProjects } from '#shared/project/catalog/hidden-projects'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import type { ProjectWindowScope } from '#shared/sidebar-list/project-window-scope'
import { createWorktreeAgentHostKeysSelector } from '../../workspace-card/activity/worktree-agent-rows-projection'
import type { SectionRowsArgs } from './sidebar-list-model'

/** How many chats each of these checkouts has, in order; re-reads when any of their agent lists change. */
export function useChatCounts(homes: readonly Worktree[]): readonly number[] {
  const projection = useAppStoreKey('agentStatusByPaneKey', (agents) => agents.projection)
  const sources = useMemo(
    () =>
      homes.map(({ id, hostId }) => ({
        id,
        // A same-id copy on another host mixes its agents in, listed here or not.
        ownKeys: createWorktreeAgentHostKeysSelector(id, hostId ?? LOCAL_EXECUTION_HOST_ID)
      })),
    [homes]
  )
  const subscribe = useCallback(
    (listener: () => void) => {
      const offs = sources.map(({ id }) => projection.subscribe(`roots\0${id}`, listener))
      if (sources.length > 0) {
        offs.push(subscribeAppStoreKeys(agentRowFields, listener))
      }
      return () => offs.forEach((off) => off())
    },
    [projection, sources]
  )
  const snapshot = useCallback(
    () =>
      sources
        .map(
          ({ id, ownKeys }) => ownKeys(useAppStore.getState(), projection.display.roots(id)).length
        )
        .join(),
    [projection, sources]
  )
  const counts = useSyncExternalStore(subscribe, snapshot, snapshot)
  return useMemo(() => (counts ? counts.split(',').map(Number) : []), [counts])
}

/** The hosts the sidebar's host filter shows; null shows all. */
export function useVisibleHostIds(): ReadonlySet<ExecutionHostId> | null {
  const visibleHostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const hostScope = useAppStoreKey('workspaceHostScope')
  return useMemo(
    () => getVisibleSidebarHostIdSet(visibleHostIds, hostScope),
    [visibleHostIds, hostScope]
  )
}

/** Where a header's main checkouts come from. */
type ProjectHomes = {
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  /** The checkout's project is hidden, its host is filtered out, or it left for another window. */
  isRowHidden: (home: Worktree) => boolean
  /** Each project section's repo ids: one project can span registrations with different ids. */
  sectionRepoIds: ReadonlyMap<string, ReadonlySet<string>>
}

type ProjectChatRowsArgs = ProjectHomes & {
  collapsedGroups: ReadonlySet<string>
}

type PlannedSections = {
  occurrencePlan: { sections: readonly { key: string; group: { repoIds: ReadonlySet<string> } }[] }
}

/** The viewport's rows: the plan's, plus the project tree's section lines. */
export function useProjectTreeRows(
  rows: HostSectionRow[],
  {
    repos,
    defaultHostId,
    projectWindowScope
  }: Pick<SectionRowsArgs, 'repos' | 'defaultHostId'> & {
    projectWindowScope?: ProjectWindowScope
  },
  collapsedGroups: ReadonlySet<string>,
  { occurrencePlan: { sections } }: PlannedSections
): HostSectionRow[] {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  // A window on one workspace lists that workspace, not its project.
  const listsProjects = !projectWindowScope || projectWindowScope.kind === 'project'
  const enabled = useShowsProjectChats() && listsProjects
  // Cached per repos array, so this is the same index the plan used.
  const { isRowHidden } = indexHiddenProjects(repos, defaultHostId)
  const filteredHostIds = useVisibleHostIds()
  // A project window ignores the host filter, as its rows do.
  const visibleHostIds = projectWindowScope ? null : filteredHostIds
  const hidePoppedOut =
    useAppStoreKey('hidePoppedOutWorkspaces') === true && !projectWindowScope && canHidePoppedOut()
  const windowOwnership = useWindowOwnershipIndex()
  const poppedOut = useMemo(
    () =>
      createPoppedOutOwnershipFilter(
        hidePoppedOut,
        hidePoppedOut ? windowOwnership : undefined,
        currentWindowKey()
      ),
    [hidePoppedOut, windowOwnership]
  )
  const homes = useMemo<ProjectHomes>(
    () => ({
      worktreesByRepo,
      isRowHidden: (home) => {
        const hostId = getWorktreeExecutionHostId(home, undefined, defaultHostId)
        return (
          isRowHidden(home) ||
          visibleHostIds?.has(hostId) === false ||
          poppedOut.isWorktreeForeignOwned(home, hostId)
        )
      },
      sectionRepoIds: new Map(
        enabled ? sections.map((section) => [section.key, section.group.repoIds]) : []
      )
    }),
    [enabled, worktreesByRepo, isRowHidden, visibleHostIds, poppedOut, defaultHostId, sections]
  )
  // Off, Tree reads nothing: no header's main checkouts are looked up or subscribed to.
  const mains = useMemo(
    () =>
      enabled
        ? rows.flatMap((row) =>
            row.type === 'header' && row.repo ? headerMainCheckouts(row, row.repo, homes) : []
          )
        : [],
    [enabled, rows, homes]
  )
  const chatCounts = useChatCounts(mains)
  const withChats = useMemo(
    () => new Set(mains.filter((_, index) => chatCounts[index] > 0).map(getWorktreeHostIdentity)),
    [mains, chatCounts]
  )
  return useMemo(
    () => (enabled ? withProjectChatRows(rows, { ...homes, collapsedGroups }, withChats) : rows),
    [enabled, rows, homes, collapsedGroups, withChats]
  )
}

/** Where a project's plain chats run: its main checkout on any branch, which for a folder project is the folder. */
export function isProjectHome(worktree: Worktree): boolean {
  return worktree.isMainWorktree && worktree.ephemeralVmCheckoutMode !== 'provisioned-root'
}

/** The main checkout on this host; a project checked out on several hosts lists each copy. */
export function mainCheckoutOf(
  repo: Repo,
  worktreesByRepo: ProjectHomes['worktreesByRepo'],
  hostId: ExecutionHostId
): Worktree | undefined {
  return worktreesByRepo[repo.id]?.find(
    (worktree) => isProjectHome(worktree) && getWorktreeExecutionHostId(worktree, repo) === hostId
  )
}

/** A project header's host: its host section's, else its own registration's (an all-hosts header's anchor). */
export function headerHostId(hostId: ExecutionHostId | undefined, repo: Repo): ExecutionHostId {
  return hostId ?? getRepoExecutionHostId(repo)
}

/** The main checkouts a header's Chats stand for. An unsplit all-hosts header covers every shown
 * host copy of each repo id in its section, rows or not, so it reads the catalog rather than the
 * hosts its rows happen to sit on. */
function headerMainCheckouts(
  row: GroupHeaderRow,
  repo: Repo,
  { worktreesByRepo, isRowHidden, sectionRepoIds }: ProjectHomes
): Worktree[] {
  if (row.hostId !== undefined) {
    const home = mainCheckoutOf(repo, worktreesByRepo, row.hostId)
    return home && !isRowHidden(home) ? [home] : []
  }
  return [...(sectionRepoIds.get(row.key) ?? [repo.id])].flatMap(
    (repoId) =>
      worktreesByRepo[repoId]?.filter((home) => isProjectHome(home) && !isRowHidden(home)) ?? []
  )
}

function isOpen(row: GroupHeaderRow, collapsedGroups: ReadonlySet<string>): boolean {
  return !collapsedGroups.has(row.collapseKey ?? row.key)
}

/** Adds each open project's Chats, "Worktrees" label and "+ chat / + worktree" line, and a folder group's Chats label. */
export function withProjectChatRows(
  rows: HostSectionRow[],
  { collapsedGroups, ...homes }: ProjectChatRowsArgs,
  mainsWithChats: ReadonlySet<string>
): HostSectionRow[] {
  const { worktreesByRepo } = homes
  const out: HostSectionRow[] = []
  // The open project's "Worktrees" label (pushed before its first worktree) and its closing actions line.
  let worktreesLabel: ProjectChatsRow | null = null
  let actions: ProjectChatsRow | null = null
  rows.forEach((row, index) => {
    if (
      row.type === 'header' ||
      row.type === 'host-header' ||
      row.type === 'project-window-marker'
    ) {
      if (actions) {
        out.push(actions)
      }
      worktreesLabel = actions = null
    } else if (row.type === 'item' && worktreesLabel) {
      out.push(worktreesLabel)
      worktreesLabel = null
    }
    out.push(row)
    if (row.type !== 'header' || !isOpen(row, collapsedGroups)) {
      return
    }
    const groupDepth = row.projectGroupDepth ?? 0
    if (!row.repo) {
      // A group backed by a folder can start its first chat here; others list only what they have.
      if (
        row.projectGroup &&
        'parentPath' in row.projectGroup &&
        (row.projectGroup.parentPath || rows[index + 1]?.type === 'folder-workspace')
      ) {
        const projectGroup = row.projectGroup
        out.push({
          type: 'project-chats',
          key: `${row.hostId ?? ''}:${row.key}:chats`,
          // Aligns with the group's session rows below it, which sit at the group's own depth.
          groupDepth,
          section: 'group-chats',
          projectGroup
        })
      }
      return
    }
    const repo = row.repo
    // "+ chat" starts on the header's host, like "+ worktree".
    const main = mainCheckoutOf(repo, worktreesByRepo, headerHostId(row.hostId, repo)) ?? null
    const base = {
      type: 'project-chats' as const,
      key: `${row.hostId ?? ''}:${row.key}`,
      repo,
      mainWorktree: main,
      groupDepth,
      pinHost: isSingleHostProjectHeader(row)
    }
    // Shown or hidden, a main checkout's own row is one line and lists no chats; empty sections hide.
    const chatSources = headerMainCheckouts(row, repo, homes).filter((home) =>
      mainsWithChats.has(getWorktreeHostIdentity(home))
    )
    const chatsShown = chatSources.length > 0
    if (chatsShown) {
      out.push({ ...base, section: 'chats', chatSources })
    }
    worktreesLabel =
      chatsShown && isGitRepoKind(repo)
        ? { ...base, key: `${base.key}:worktrees`, section: 'worktrees' }
        : null
    actions = { ...base, key: `${base.key}:actions`, section: 'actions' }
  })
  if (actions) {
    out.push(actions)
  }
  return out
}
