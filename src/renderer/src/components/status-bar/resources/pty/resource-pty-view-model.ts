import {
  ptySessionIdentity,
  type PtyListedSession
} from '#shared/terminal/pty/lifecycle/pty-listed-session'
import type { Worktree } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '#shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { getTerminalTab } from '@/store/terminals/ownership/terminal-tab-owner-index'
// oxfmt-ignore
import { readLiveRuntimePaneTitle, readLiveTerminalTabTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import { recentStamp } from '#shared/sidebar-list/sorting/stamp-order'
import { compareNumericLocaleText } from '#shared/i18n/locale-text-collators'
import {
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt,
  type WorkspaceActivityStampSlots
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import {
  buildResourceSessionBindingIndex,
  type ResourceSessionBindingIndex,
  type ResourceSessionBindingInputs
} from '../workspace-attribution/resource-session-bindings'
import {
  deriveWorktreeNameFromWorktreeId,
  resolveDaemonSessionLabel
} from '../workspace-attribution/resource-session-labels'
import { qualifyDuplicateWorkspaceNames } from './resource-pty-group-names'

export type ResourcePtyRow = {
  session: PtyListedSession
  identity: string
  label: string
  usesRuntimeTitle: boolean
  sortName: string
  lastActivityAt: number
  workspace: string | null
  project: string | null
  workspaceId: string | null
  workspacePath: string | null
  tabId: string | null
  paneKey: string | null
  binding: 'bound' | 'unbound' | 'pending'
}

/** One line in the PTYs tab: every PTY without a tab, or one workspace's PTYs. */
export type ResourcePtyGroup = {
  key: string
  kind: 'unbound' | 'workspace'
  name: string | null
  rows: ResourcePtyRow[]
}

export function resourcePtyProcessBaseName(process: string | undefined): string {
  const leaf = process?.trim().split(/[\\/]/).pop()
  return leaf ? leaf.toLowerCase().replace(/\.exe$/, '') : ''
}

export function resourcePtyRowLabel(
  row: ResourcePtyRow,
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>,
  liveTabs: ResourceSessionBindingInputs['tabsByWorktree'],
  layouts: ResourceSessionBindingInputs['terminalLayoutsByTabId']
): string {
  if (!row.usesRuntimeTitle || !row.tabId) {
    return row.label
  }
  const leafId = row.paneKey ? parsePaneKey(row.paneKey)?.leafId : undefined
  if (leafId) {
    const mounted = findRegisteredTerminalTab(row.tabId, row.workspaceId ?? undefined)?.tab
    const paneId = mounted?.getManager()?.getNumericIdForLeaf(leafId)
    const title =
      paneId != null && mounted?.getPtyIdForPane(paneId) === row.session.id
        ? readLiveRuntimePaneTitle(runtimePaneTitlesByTabId, row.tabId, paneId)
        : undefined
    const paneTitle = title?.trim() || layouts?.[row.tabId]?.titlesByLeafId?.[leafId]?.trim()
    if (paneTitle) {
      return paneTitle
    }
  }
  const tab = getTerminalTab(liveTabs, row.tabId)
  const fallback = tab ? readLiveTerminalTabTitle(tab.id, tab.title).trim() : ''
  return tab?.defaultTitle?.trim() || fallback || row.label
}

export function buildResourcePtyRows(args: {
  sessions: readonly PtyListedSession[]
  bindings: ResourceSessionBindingInputs
  worktrees: readonly Worktree[]
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  activityStamps: WorkspaceActivityStampSlots
}): ResourcePtyRow[] {
  const repoById = new Map(args.repos.map((repo) => [repo.id, repo]))
  const localRepos = new Map(
    args.repos
      .filter((repo) => getRepoExecutionHostId(repo) === 'local')
      .map((repo) => [repo.id, repo])
  )
  const isLocal = (workspace: Worktree): boolean =>
    getWorktreeExecutionHostId(
      workspace,
      workspace.repoId ? repoById.get(workspace.repoId) : undefined
    ) === 'local'
  const worktrees = new Map(
    args.worktrees.filter(isLocal).map((workspace) => [workspace.id, workspace])
  )
  const remoteIds = new Set(
    args.worktrees.filter((workspace) => !isLocal(workspace)).map((workspace) => workspace.id)
  )
  const bindings = indexLocalBindings(args.bindings, worktrees, remoteIds)
  const projectGroups = localProjectGroupNames(args.projectGroups)
  const sessions = new Map(args.sessions.map((session) => [ptySessionIdentity(session), session]))
  const countsById = new Map<string, number>()
  for (const session of sessions.values()) {
    countsById.set(session.id, (countsById.get(session.id) ?? 0) + 1)
  }
  const lookups: ResourcePtyLookups = {
    countsById,
    bindings,
    workspaceSessionReady: args.bindings.workspaceSessionReady,
    worktrees,
    localRepos,
    projectGroups,
    activityStamps: args.activityStamps
  }
  return [...sessions.values()].map((session) => resourcePtyRow(session, lookups))
}

/** Which tab and workspace on this computer each terminal belongs to. */
function indexLocalBindings(
  inputs: ResourceSessionBindingInputs,
  worktrees: ReadonlyMap<string, Worktree>,
  remoteIds: ReadonlySet<string>
): ResourceSessionBindingIndex {
  // Why: another host can hold the same workspace id; this computer's tabs must stay bound.
  const tabsByWorktree = Object.fromEntries(
    Object.entries(inputs.tabsByWorktree).filter(([id]) => worktrees.has(id) || !remoteIds.has(id))
  )
  const localTabIds = new Set(
    Object.values(tabsByWorktree).flatMap((tabs) => tabs.map((tab) => tab.id))
  )
  const ptyIdsByTabId = Object.fromEntries(
    Object.entries(inputs.ptyIdsByTabId).filter(([id]) => localTabIds.has(id))
  )
  const terminalLayoutsByTabId = Object.fromEntries(
    Object.entries(inputs.terminalLayoutsByTabId ?? {}).filter(([id]) => localTabIds.has(id))
  )
  return buildResourceSessionBindingIndex({
    ...inputs,
    tabsByWorktree,
    deferredSshSessionIdsByTabId: {},
    ptyIdsByTabId,
    terminalLayoutsByTabId
  })
}

function localProjectGroupNames(groups: readonly ProjectGroup[]): Map<string, string> {
  return new Map(
    groups
      .filter(
        (group) =>
          !group.connectionId && (!group.executionHostId || group.executionHostId === 'local')
      )
      .map((group) => [group.id, group.name])
  )
}

function projectNameOf(
  workspace: Worktree | undefined,
  projectGroups: ReadonlyMap<string, string>,
  localRepos: ReadonlyMap<string, Repo>
): string | undefined {
  const groupId = projectGroupIdFromRepoId(workspace?.repoId)
  if (!workspace?.repoId) {
    return undefined
  }
  return groupId ? projectGroups.get(groupId) : localRepos.get(workspace.repoId)?.displayName
}

type ResourcePtyLookups = {
  countsById: ReadonlyMap<string, number>
  bindings: ResourceSessionBindingIndex
  workspaceSessionReady: boolean
  worktrees: ReadonlyMap<string, Worktree>
  localRepos: ReadonlyMap<string, Repo>
  projectGroups: ReadonlyMap<string, string>
  activityStamps: WorkspaceActivityStampSlots
}

function resourcePtyRow(session: PtyListedSession, lookups: ResourcePtyLookups): ResourcePtyRow {
  const { bindings } = lookups
  const routeUnknown = session.routed === undefined && (lookups.countsById.get(session.id) ?? 0) > 1
  const tabId =
    session.routed === false || routeUnknown
      ? null
      : (bindings.ptyIdToTabId.get(session.id) ?? null)
  const workspaceId = (tabId && bindings.tabIdToWorktreeId.get(tabId)) || session.worktreeId || null
  const workspace = workspaceId ? lookups.worktrees.get(workspaceId) : undefined
  const workspaceName = workspace
    ? workspace.displayName?.trim() || deriveWorktreeNameFromWorktreeId(workspace.id)
    : null
  const tab =
    workspaceId && tabId ? bindings.tabsByIdByWorktree.get(workspaceId)?.get(tabId)?.tab : undefined
  const project = projectNameOf(workspace, lookups.projectGroups, lookups.localRepos)
  const label =
    !tabId && session.title.trim()
      ? session.title.trim()
      : resolveDaemonSessionLabel(session, workspaceId, tabId, NO_RUNTIME_TITLES, bindings)
  return {
    session,
    identity: ptySessionIdentity(session),
    label,
    usesRuntimeTitle: !!tab && !tab.customTitle?.trim(),
    sortName: tab?.customTitle?.trim() || tab?.defaultTitle?.trim() || session.id,
    lastActivityAt: workspace
      ? recentStamp({
          lastActivityAt: selectWorkspaceLastActivityAt(
            selectActivityStampsFor(lookups.activityStamps, workspace.id),
            workspace
          )
        })
      : 0,
    workspace: workspaceName,
    workspaceId: workspace?.id ?? null,
    workspacePath: workspace?.path ?? null,
    project: project ?? null,
    tabId,
    paneKey: tabId ? (bindings.paneKeyByPtyId.get(session.id) ?? null) : null,
    binding:
      !lookups.workspaceSessionReady || routeUnknown ? 'pending' : tabId ? 'bound' : 'unbound'
  }
}

const NO_RUNTIME_TITLES = { runtimePaneTitlesByTabId: {} }

const UNBOUND_RESOURCE_PTY_GROUP_KEY = 'unbound'

export function resourcePtyGroupKey(row: ResourcePtyRow): string {
  return row.binding === 'unbound'
    ? UNBOUND_RESOURCE_PTY_GROUP_KEY
    : `workspace:${row.workspaceId ?? ''}`
}

export function groupResourcePtyRows(rows: readonly ResourcePtyRow[]): ResourcePtyGroup[] {
  const unbound: ResourcePtyGroup = {
    key: UNBOUND_RESOURCE_PTY_GROUP_KEY,
    kind: 'unbound',
    name: null,
    rows: []
  }
  const workspaces = new Map<
    string,
    ResourcePtyGroup & { sortName: string; lastActivityAt: number; id: string }
  >()
  for (const row of rows) {
    if (row.binding === 'unbound') {
      unbound.rows.push(row)
      continue
    }
    const id = row.workspaceId ?? ''
    let workspace = workspaces.get(id)
    if (!workspace) {
      workspace = {
        key: resourcePtyGroupKey(row),
        kind: 'workspace',
        id,
        name: row.workspace,
        sortName: row.workspace?.trim().toLocaleLowerCase() ?? '\uffff',
        lastActivityAt: 0,
        rows: []
      }
      workspaces.set(id, workspace)
    }
    workspace.rows.push(row)
    workspace.lastActivityAt = Math.max(workspace.lastActivityAt, row.lastActivityAt)
  }
  const byName = (a: ResourcePtyRow, b: ResourcePtyRow): number =>
    compareNumericLocaleText(a.sortName, b.sortName) || a.session.id.localeCompare(b.session.id)
  const groups: ResourcePtyGroup[] = [...workspaces.values()].sort(
    (a, b) =>
      b.lastActivityAt - a.lastActivityAt ||
      compareNumericLocaleText(a.sortName, b.sortName) ||
      a.id.localeCompare(b.id)
  )
  for (const group of groups) {
    group.rows.sort(byName)
  }
  qualifyDuplicateWorkspaceNames(groups)
  if (unbound.rows.length > 0) {
    unbound.rows.sort(byName)
    // Why first: PTYs no tab owns are the cleanup target, so they stay one click away.
    groups.unshift(unbound)
  }
  return groups
}

// Built on first lookup so refreshes nobody reads by key skip the map.
const rowsByKeyCache = new WeakMap<readonly ResourcePtyRow[], Map<string, ResourcePtyRow>>()

export function findPtyRow(
  rows: readonly ResourcePtyRow[],
  key: string
): ResourcePtyRow | undefined {
  let rowsByKey = rowsByKeyCache.get(rows)
  if (!rowsByKey) {
    rowsByKey = new Map(rows.map((row) => [row.identity, row]))
    rowsByKeyCache.set(rows, rowsByKey)
  }
  return rowsByKey.get(key)
}
