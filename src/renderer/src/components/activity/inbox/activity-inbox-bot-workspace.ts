// Whether an agent's workspace belongs to a bot: the bot's home folder, or a workspace nested under that home.
// The inbox draws such agents as the bot, and lists only what they need from you, never their finished turns:
// a bot works for others and on its own, so its "Done" is not news to you.
import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import {
  botOfFolders,
  selectFolderAncestors,
  selectFolderAncestorsByIdentity
} from '@/components/bots/use-worktree-bot'
import type { Bot } from '../../../../../shared/bot-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getVisibleSidebarHostIdSet } from '../../../../../shared/sidebar-list/hosts/host-filtering'
import type { Worktree } from '../../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { isActivityInboxBotHostVisible } from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  collectCandidateWorktrees,
  resolveActivityPaneExecutionHostId,
  type PaneEntryRef
} from './activity-inbox-pane-host'

type WorkspaceRef = Pick<Worktree, 'id' | 'hostId'>

/** The bot owning `workspace`, or null; reads the store and runtime statuses as they are now. */
export function botOfWorkspace(
  state: AppState,
  bots: readonly Bot[],
  workspace: WorkspaceRef
): Bot | null {
  if (bots.length === 0) {
    return null
  }
  return (
    // On its host: a paired server's workspace never names a bot of another host with the same id.
    findBotByWorkspace(bots, workspace.id, workspace.hostId) ??
    botOfFolders(selectFolderAncestors(state, readRuntimeStatuses(), workspace), bots)
  )
}

/** The same, from the workspace id and optional pane routing an agent's row carries. */
export function isBotWorkspaceId(
  state: AppState,
  bots: readonly Bot[],
  worktreeId: string,
  entry?: PaneEntryRef,
  paneKey?: string
): boolean {
  if (bots.length === 0) {
    return false
  }
  const entryHostId = resolveActivityPaneExecutionHostId(state, worktreeId, paneKey, entry)
  if (entryHostId !== undefined) {
    const worktree = state.getKnownWorktreeById(worktreeId, entryHostId)
    return worktree !== undefined
      ? botOfWorkspace(state, bots, worktree) !== null
      : findBotByWorkspace(bots, worktreeId, entryHostId) !== null
  }
  const nonSshOnly = entry?.connectionId === null
  const candidates = collectCandidateWorktrees(
    state,
    worktreeId,
    nonSshOnly,
    getIndexedRepoMap(state.repos),
    getSettingsFocusedExecutionHostId(state.settings)
  )
  if (candidates.length > 0) {
    return candidates.every((wt) => botOfWorkspace(state, bots, wt) !== null)
  }
  const eligibleBots = nonSshOnly ? bots.filter((bot) => !bot.hostId.startsWith('ssh:')) : bots
  return findBotByWorkspace(eligibleBots, worktreeId) !== null
}

/** Stable primitive key of every workspace owned by `bots` (home folders and nested workspaces), so
 *  unrelated worktree updates produce the exact same string and never re-run the rail dot's pane scan. */
export function selectBotWorkspaceIdsKey(
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[]
): string {
  if (bots.length === 0) {
    return ''
  }
  const keys: string[] = []
  for (const bot of bots) {
    keys.push(`${bot.hostId}\u0000${folderWorkspaceKey(bot.folderWorkspaceId)}`)
  }
  for (const [identity, ancestors] of selectFolderAncestorsByIdentity(state, statuses)) {
    if (botOfFolders(ancestors, bots) !== null) {
      keys.push(identity)
    }
  }
  keys.sort()
  return keys.join('\u0001')
}

export function visibleWorkspaceHostIdSetOf(
  state: Partial<Pick<AppState, 'visibleWorkspaceHostIds' | 'workspaceHostScope'>>
): ReadonlySet<ExecutionHostId> | null {
  // Partial store mocks omit both fields; treat that as unfiltered.
  if (state.visibleWorkspaceHostIds === undefined && state.workspaceHostScope === undefined) {
    return null
  }
  return getVisibleSidebarHostIdSet(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope ?? ALL_EXECUTION_HOSTS_SCOPE
  )
}

/** Unknown-worktree bot fallback, qualified by the thread's host to avoid cross-host folder ID collisions. */
export function fallbackBotOwnerForThread(
  state: AppState,
  bots: readonly Bot[],
  thread: { worktree: WorkspaceRef }
): Bot | null {
  if (bots.length === 0) {
    return null
  }
  const fallback = findBotByWorkspace(bots, thread.worktree.id, thread.worktree.hostId)
  return fallback !== null &&
    state.getKnownWorktreeById(thread.worktree.id, thread.worktree.hostId) === undefined
    ? fallback
    : null
}

/** Whether a pane belongs to a host visible under the matching sidebar Hosts filter. */
export function isActivityWorkspaceVisible(
  state: AppState,
  bots: readonly Bot[],
  worktreeId: string,
  entry?: PaneEntryRef,
  paneKey?: string,
  ptyId?: string
): boolean {
  const botsVisibleHostIds = state.botsVisibleHostIds ?? null
  const visibleWorkspaceHostIds = visibleWorkspaceHostIdSetOf(state)
  if (botsVisibleHostIds === null && visibleWorkspaceHostIds === null) {
    return true
  }
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const repoMap = getIndexedRepoMap(state.repos)
  const entryHostId = resolveActivityPaneExecutionHostId(state, worktreeId, paneKey, entry, ptyId)
  if (entryHostId !== undefined) {
    const worktree = state.getKnownWorktreeById(worktreeId, entryHostId)
    const ownerBot =
      bots.length === 0
        ? null
        : worktree !== undefined
          ? botOfWorkspace(state, bots, worktree)
          : findBotByWorkspace(bots, worktreeId, entryHostId)
    if (ownerBot !== null) {
      return isActivityInboxBotHostVisible(ownerBot.hostId, botsVisibleHostIds)
    }
    return visibleWorkspaceHostIds === null || visibleWorkspaceHostIds.has(entryHostId)
  }
  const nonSshOnly = entry?.connectionId === null
  const candidates = collectCandidateWorktrees(
    state,
    worktreeId,
    nonSshOnly,
    repoMap,
    defaultHostId
  )
  if (candidates.length > 0) {
    return candidates.some((wt) => {
      const ownerBot = bots.length === 0 ? null : botOfWorkspace(state, bots, wt)
      if (ownerBot !== null) {
        return isActivityInboxBotHostVisible(ownerBot.hostId, botsVisibleHostIds)
      }
      return (
        visibleWorkspaceHostIds === null ||
        visibleWorkspaceHostIds.has(
          getWorktreeExecutionHostId(wt, repoMap.get(wt.repoId), defaultHostId)
        )
      )
    })
  }
  const candidateBots = bots.filter(
    (bot) =>
      (!nonSshOnly || !bot.hostId.startsWith('ssh:')) &&
      findBotByWorkspace([bot], worktreeId, bot.hostId) !== null
  )
  if (candidateBots.length > 0) {
    return candidateBots.some((bot) =>
      isActivityInboxBotHostVisible(bot.hostId, botsVisibleHostIds)
    )
  }
  return (
    visibleWorkspaceHostIds === null ||
    visibleWorkspaceHostIds.has(nonSshOnly ? LOCAL_EXECUTION_HOST_ID : defaultHostId)
  )
}

export function isOpenedActivityEntryVisible(
  opened: ActivityInboxEntry,
  state: AppState,
  bots: readonly Bot[] = [],
  allThreads: readonly AgentPaneThread[] = []
): boolean {
  const botsVisibleHostIds = state.botsVisibleHostIds ?? null
  if (opened.kind === 'access') {
    return isActivityInboxBotHostVisible(opened.request.hostId, botsVisibleHostIds)
  }
  if (opened.kind === 'item') {
    return isActivityInboxBotHostVisible(opened.bot.hostId, botsVisibleHostIds)
  }
  const liveThread =
    allThreads.find((candidate) => candidate.paneKey === opened.thread.paneKey) ?? opened.thread
  const ownerBot =
    botOfWorkspace(state, bots, liveThread.worktree) ??
    fallbackBotOwnerForThread(state, bots, liveThread)
  if (ownerBot !== null) {
    return isActivityInboxBotHostVisible(ownerBot.hostId, botsVisibleHostIds)
  }
  const visibleWorkspaceHostIds = visibleWorkspaceHostIdSetOf(state)
  if (visibleWorkspaceHostIds === null) {
    return true
  }
  const hostId = getWorktreeExecutionHostId(
    liveThread.worktree,
    liveThread.repo ?? undefined,
    getSettingsFocusedExecutionHostId(state.settings)
  )
  return visibleWorkspaceHostIds.has(hostId)
}

export function selectActivityInboxHostFilterKey(
  state: Pick<
    AppState,
    'botsVisibleHostIds' | 'visibleWorkspaceHostIds' | 'workspaceHostScope' | 'settings'
  >
): string {
  const botHosts = state.botsVisibleHostIds ? state.botsVisibleHostIds.join(',') : '*'
  const workspaceHosts = state.visibleWorkspaceHostIds
    ? state.visibleWorkspaceHostIds.join(',')
    : state.workspaceHostScope
  return `${botHosts}\u0000${workspaceHosts}\u0000${getSettingsFocusedExecutionHostId(state.settings)}`
}

export function useActivityInboxHostFilterKey(): string {
  const storeKey = useAppStoreFields(
    ['botsVisibleHostIds', 'visibleWorkspaceHostIds', 'workspaceHostScope', 'settings'] as const,
    selectActivityInboxHostFilterKey
  )
  const sharedHosts = useSharedBotHosts()
  return `${storeKey}\u0000${sharedHosts.map((host) => host.environmentId).join(',')}`
}
