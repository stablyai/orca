/**
 * The local partition as startup reads it once WSL hosts own some of its projects: a moved
 * workspace keeps only its native chat tabs. Its terminals, editors and
 * browser tabs are retained on disk for a downgrade, but the host's partition now holds the live
 * copies under the same tab ids, so they must leave before the host partitions merge in.
 */
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { HostSessionSlices } from '../../lib/workspace/persistence/workspace-session-host-split'
import {
  folderWorkspaceKey,
  isWorkspaceKey,
  normalizeWorkspaceSessionKeyToWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  filterWorkspaceRows,
  workspaceIdsNamedByPartition
} from '../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import { filterWorkspaceSessionTabs } from '../../../../shared/workspace-session/workspace-session-tab-filter'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { mergeWorkspaceSessionRecordField } from '../../../../shared/workspace-session/workspace-session-host-records'
import type { AppState } from '../types'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { drawnTabsSession } from './wsl-moved-folder-chats'
import { wslMovedLocalChatIds } from '@/runtime/workspace-layout/server/wsl-moved-host-chat-copies'
import { isWslMovedChatTab, movedProjectForKey } from './wsl-moved-projects'

// The tab bar alone: hydration picks a chat-only workspace's focus from its groups.
const CHAT_TAB_FIELDS = [
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

export function withoutWslMovedLocalRows(
  local: WorkspaceSessionState,
  projects: readonly WslMovedProject[]
): WorkspaceSessionState {
  if (projects.length === 0) {
    return local
  }
  const moved = new Set(
    [...workspaceIdsNamedByPartition(local)].filter(
      (workspaceId) => movedProjectForKey(projects, workspaceId) !== null
    )
  )
  if (moved.size === 0) {
    return local
  }
  const isMoved = (owner: string): boolean =>
    moved.has(normalizeWorkspaceSessionKeyToWorkspaceId(owner))
  const chats = filterWorkspaceSessionTabs(
    local,
    (owner, tab) => !isMoved(owner) || isWslMovedChatTab(tab)
  )
  const rest = structuredClone(filterWorkspaceRows(chats, (workspaceId) => !moved.has(workspaceId)))
  const withChats = new Set(
    Object.entries(chats.unifiedTabs ?? {}).flatMap(([owner, tabs]) =>
      isMoved(owner) && tabs.length > 0 ? [normalizeWorkspaceSessionKeyToWorkspaceId(owner)] : []
    )
  )
  // The tab bar is keyed by workspace, so it needs no second index of every terminal and file.
  const kept = <T>(rows: Record<string, T>): [string, T][] =>
    withChats.size === 0
      ? []
      : Object.entries(rows).filter(([owner]) =>
          withChats.has(normalizeWorkspaceSessionKeyToWorkspaceId(owner))
        )
  const chatRows = {
    unifiedTabs: Object.fromEntries(
      kept(chats.unifiedTabs ?? {}).map(([owner, tabs]) => [owner, tabs.map(withLocalChatHost)])
    ),
    tabGroups: chats.tabGroups && Object.fromEntries(kept(chats.tabGroups)),
    tabGroupLayouts: chats.tabGroupLayouts && Object.fromEntries(kept(chats.tabGroupLayouts))
  }
  for (const field of CHAT_TAB_FIELDS) {
    mergeWorkspaceSessionRecordField(rest, field, chatRows)
  }
  return rest
}

/** Chats saved before tabs named their computer: beside a host's tabs, only that name tells them apart. */
function withLocalChatHost(tab: Tab): Tab {
  return { ...tab, executionHostId: tab.executionHostId ?? LOCAL_EXECUTION_HOST_ID }
}

/** A host's partition without its dead copies of chats this computer keeps. */
function withoutHostChatCopies(
  session: WorkspaceSessionState,
  projects: readonly WslMovedProject[]
): WorkspaceSessionState {
  const localChatIds = wslMovedLocalChatIds(projects)
  return localChatIds.size > 0
    ? filterWorkspaceSessionTabs(
        session,
        (_owner, tab) => !isWslMovedChatTab(tab) || !localChatIds.has(tab.entityId)
      )
    : session
}

/**
 * A moved folder's kept chats join the tab bar of the host partition naming the same key. Left in
 * the local partition they would win that key and park the host's tabs.
 */
export function withWslMovedFolderChatsOnHosts(
  slices: HostSessionSlices,
  projects: readonly WslMovedProject[]
): HostSessionSlices {
  const local = slices[LOCAL_EXECUTION_HOST_ID]
  if (!local?.unifiedTabs || projects.length === 0) {
    return slices
  }
  const moved = new Set<string>(
    projects.flatMap(({ kind, id }) => (kind === 'folder' && id ? [folderWorkspaceKey(id)] : []))
  )
  if (moved.size === 0) {
    return slices
  }
  const keys = Object.keys(local.unifiedTabs).filter((key) => moved.has(key))
  if (keys.length === 0) {
    return slices
  }
  const next = { ...slices }
  const placed = new Set<string>()
  // The first runtime partition naming a folder owns it.
  for (const id of Object.keys(slices)) {
    if (placed.size === keys.length) {
      break
    }
    const host = parseExecutionHostId(id)
    if (host?.kind !== 'runtime') {
      continue
    }
    const session = slices[host.id]
    if (!session) {
      continue
    }
    const named = workspaceIdsNamedByPartition(session)
    const folders = keys.filter((key) => !placed.has(key) && named.has(key))
    if (folders.length > 0) {
      next[host.id] = withChatsInTabBars(session, local, folders)
      for (const key of folders) {
        placed.add(key)
      }
    }
  }
  return placed.size > 0
    ? { ...next, local: filterWorkspaceRows(local, (workspaceId) => !placed.has(workspaceId)) }
    : slices
}

function withChatsInTabBars(
  host: WorkspaceSessionState,
  local: WorkspaceSessionState,
  keys: readonly string[]
): WorkspaceSessionState {
  if (keys.length === 0) {
    return host
  }
  const unifiedTabs = { ...host.unifiedTabs }
  const tabGroups = { ...host.tabGroups }
  let tabGroupLayouts: WorkspaceSessionState['tabGroupLayouts']
  for (const key of keys) {
    const groups = tabGroups[key] ?? []
    const group = groups.find(({ id }) => id === host.activeGroupIdByWorktree?.[key]) ?? groups[0]
    const chats = (local.unifiedTabs?.[key] ?? []).map((tab): Tab => ({
      ...tab,
      groupId: group?.id ?? tab.groupId
    }))
    unifiedTabs[key] = [...(unifiedTabs[key] ?? []), ...chats]
    tabGroups[key] = group
      ? groups.map((entry) =>
          entry === group
            ? { ...group, tabOrder: [...group.tabOrder, ...chats.map(({ id }) => id)] }
            : entry
        )
      : (local.tabGroups?.[key] ?? [])
    const layout = local.tabGroupLayouts?.[key]
    if (!group && layout) {
      tabGroupLayouts ??= { ...host.tabGroupLayouts }
      tabGroupLayouts[key] = layout
    }
  }
  return { ...host, unifiedTabs, tabGroups, ...(tabGroupLayouts ? { tabGroupLayouts } : {}) }
}

type SessionReadOptions = {
  readonly workspaceKeys?: readonly string[]
  readonly deferHydrationConfirm?: boolean
}

type SessionRead = {
  get: (hostId?: ExecutionHostId, options?: SessionReadOptions) => Promise<WorkspaceSessionState>
  listPureClientFrozen?: () => Promise<string[]>
}

/** The session read startup hydrates from, with moved workspaces' retained local rows left out. */
export function wslMovedSessionReadApi(
  projects: readonly WslMovedProject[],
  api: SessionRead = window.api.session
): SessionRead & { arrange: (slices: HostSessionSlices) => HostSessionSlices } {
  return {
    arrange: (slices) => withWslMovedFolderChatsOnHosts(slices, projects),
    ...(api.listPureClientFrozen
      ? { listPureClientFrozen: () => api.listPureClientFrozen!() }
      : {}),
    get: async (hostId) =>
      hostId === undefined
        ? withoutWslMovedLocalRows(await api.get(), projects)
        : withoutHostChatCopies(await api.get(hostId), projects)
  }
}

/** This computer's partition with only the chats it keeps for the moved folders `keys` names. */
async function readMovedFolderChats(
  projects: readonly WslMovedProject[],
  keys: readonly string[],
  api: SessionRead
): Promise<WorkspaceSessionState> {
  return withoutWslMovedLocalRows(
    await api.get(LOCAL_EXECUTION_HOST_ID, { workspaceKeys: keys, deferHydrationConfirm: true }),
    projects
  )
}

/**
 * The kept chats of moved folders that came into this window when their host had nothing saved for
 * them: they join whatever the window draws there, since that read must not replace its tabs.
 */
export async function showMovedInWslFolderChats(
  getState: () => AppState,
  hostId: ExecutionHostId,
  keys: readonly string[],
  api: SessionRead = window.api.session
): Promise<void> {
  const projects = getState().wslMovedProjects
  const folderKeys = keys
    .filter(isWorkspaceKey)
    .filter((key) => movedProjectForKey(projects, key)?.kind === 'folder')
  if (folderKeys.length === 0) {
    return
  }
  const local = await readMovedFolderChats(projects, folderKeys, api)
  for (const key of folderKeys) {
    const state = getState()
    const chats = local.unifiedTabs?.[key] ?? []
    if (chats.length === 0 || !isWorkspaceOwnedByThisWindow(key, hostId)) {
      continue
    }
    state.hydrateTabsSession(withChatsInTabBars(drawnTabsSession(state, key), local, [key]), {
      replaceWorkspaceKeys: [key],
      additionalValidWorkspaceKeys: [key]
    })
  }
}

function hasSavedTabs(session: WorkspaceSessionState, key: string): boolean {
  return [
    session.unifiedTabs,
    session.tabsByWorktree,
    session.openFilesByWorktree,
    session.browserTabsByWorktree
  ].some((rows) => rows !== undefined && Object.hasOwn(rows, key))
}

/** The moved folders among `keys` that a host's partition has no tabs saved for. */
export function wslMovedFoldersUnsavedOnHost(
  projects: readonly WslMovedProject[],
  session: WorkspaceSessionState,
  keys: readonly string[]
): string[] {
  return keys.filter(
    (key) => movedProjectForKey(projects, key)?.kind === 'folder' && !hasSavedTabs(session, key)
  )
}

/** A host's partition read for workspaces that just moved into this window, with their kept chats. */
export async function readMovedInWslHostSession(
  projects: readonly WslMovedProject[],
  hostId: ExecutionHostId,
  options?: SessionReadOptions,
  api: SessionRead = window.api.session
): Promise<WorkspaceSessionState> {
  const session = await api.get(hostId, options)
  if (projects.length === 0 || parseExecutionHostId(hostId)?.kind !== 'runtime') {
    return session
  }
  // Added to a read without the folder's tabs, the chats would replace the ones the window draws there.
  const folderKeys = projects
    .flatMap(({ kind, id }) => (kind === 'folder' ? [folderWorkspaceKey(id)] : []))
    .filter((key) => hasSavedTabs(session, key))
  if (folderKeys.length === 0) {
    return session
  }
  const local = await readMovedFolderChats(projects, folderKeys, api)
  return withChatsInTabBars(
    withoutHostChatCopies(session, projects),
    local,
    folderKeys.filter((key) => local.unifiedTabs?.[key]?.length)
  )
}
