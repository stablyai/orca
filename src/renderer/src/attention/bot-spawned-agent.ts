import type { AppState } from '@/store/types'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  selectLineageStoreInstallationId,
  selectSidebarLineageParentIdentities
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFreshNonDoneAgentStatus } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { withApprovalTitle } from '../../../shared/orchestration/workers/dispatched-worker-attention'
import {
  notificationWorkspaceExecutionHostForOwner,
  type NotificationWorkspaceOwner
} from '../../../shared/notifications/notification-source'
import {
  createBotOwnerMatcher,
  isHome,
  isTopLevelBotWorkspace,
  type BotHomeOwner
} from '../../../shared/bots/bot-homes'
import {
  agreedBotWorkspacePlace,
  isCrossStoreParentBotOwned,
  type BotSpawnedAgentNews,
  type BotWorkspacePlace
} from '../../../shared/bots/bot-spawned-agent-mute'
import { getFolderWorkspaceHostIdentity } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { isCrossStoreWorkspaceLineage } from '../../../shared/worktree/lineage/cross-store-lineage-records'
import { lineageStoreKeyOfRow } from '../../../shared/worktree/lineage/cross-store-lineage-resolution'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../shared/worktree/types'

export type ReadBotWorkspacePlaceOptions = {
  executionHostId?: ExecutionHostId | null
  statuses: RuntimeStatuses
}

type WorktreeIndex = {
  byId: ReadonlyMap<string, readonly Worktree[]>
  byIdentity: ReadonlyMap<string, Worktree>
}

type FolderIndex = {
  byKey: ReadonlyMap<string, readonly FolderWorkspace[]>
  byIdentity: ReadonlyMap<string, FolderWorkspace>
}

const EMPTY_WORKTREES: readonly Worktree[] = []
const EMPTY_FOLDERS: readonly FolderWorkspace[] = []
const worktreeIndexCache = new WeakMap<Record<string, Worktree[]>, WorktreeIndex>()
const folderIndexCache = new WeakMap<readonly FolderWorkspace[], FolderIndex>()
const hasCrossStoreCache = new WeakMap<Record<string, Record<string, unknown>>, boolean>()

function getWorktreeIndex(worktreesByRepo: Record<string, Worktree[]>): WorktreeIndex {
  const cached = worktreeIndexCache.get(worktreesByRepo)
  if (cached) {
    return cached
  }
  const byId = new Map<string, Worktree[]>()
  const byIdentity = new Map<string, Worktree>()
  for (const worktree of getIndexedAllWorktrees(worktreesByRepo)) {
    byIdentity.set(getWorktreeHostIdentity(worktree), worktree)
    const bucket = byId.get(worktree.id)
    if (bucket) {
      bucket.push(worktree)
    } else {
      byId.set(worktree.id, [worktree])
    }
  }
  const index: WorktreeIndex = { byId, byIdentity }
  worktreeIndexCache.set(worktreesByRepo, index)
  return index
}

function getFolderIndex(folders: readonly FolderWorkspace[]): FolderIndex {
  const cached = folderIndexCache.get(folders)
  if (cached) {
    return cached
  }
  const byKey = new Map<string, FolderWorkspace[]>()
  const byIdentity = new Map<string, FolderWorkspace>()
  for (const folder of folders) {
    const key = folderWorkspaceKey(folder.id)
    byIdentity.set(getFolderWorkspaceHostIdentity(folder), folder)
    const bucket = byKey.get(key)
    if (bucket) {
      bucket.push(folder)
    } else {
      byKey.set(key, [folder])
    }
  }
  const index: FolderIndex = { byKey, byIdentity }
  folderIndexCache.set(folders, index)
  return index
}

function hasAnyCrossStoreLineage(
  byStore: AppState['crossStoreLineageByStoreKey'] | undefined
): boolean {
  if (!byStore) {
    return false
  }
  const cached = hasCrossStoreCache.get(byStore)
  if (cached !== undefined) {
    return cached
  }
  let found = false
  for (const store of Object.values(byStore)) {
    if (store && Object.keys(store).length > 0) {
      found = true
      break
    }
  }
  hasCrossStoreCache.set(byStore, found)
  return found
}

/** Preserves the physical host (e.g. SSH via paired HUB), falling back to the runtime environment host. */
export function executionHostIdForNotificationOwner(
  owner: NotificationWorkspaceOwner | null | undefined
): ExecutionHostId | undefined {
  const physical = notificationWorkspaceExecutionHostForOwner(owner ?? null)
  if (physical) {
    return physical
  }
  return owner?.runtimeEnvironmentId
    ? toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
    : undefined
}

function runtimePaneTitleForPaneKey(
  state: Partial<Pick<AppState, 'runtimePaneTitlesByTabId'>>,
  paneKey: string | undefined
): string | undefined {
  const parsed = paneKey ? parsePaneKey(paneKey) : null
  return parsed ? state.runtimePaneTitlesByTabId?.[parsed.tabId]?.[parsed.leafId] : undefined
}

/** Shared bell classification so bell unread markers and bell banners agree on permission waits. */
export function terminalBellBotSpawnedNews(
  state: Pick<AppState, 'agentStatusByPaneKey'> &
    Partial<Pick<AppState, 'runtimePaneTitlesByTabId'>>,
  paneKey: string | undefined,
  terminalTitle?: string
): BotSpawnedAgentNews {
  const stored = paneKey ? state.agentStatusByPaneKey.get(paneKey) : undefined
  const fresh = isFreshNonDoneAgentStatus(stored) ? stored : undefined
  const effectiveTitle = terminalTitle ?? runtimePaneTitleForPaneKey(state, paneKey)
  return {
    agentState: withApprovalTitle(fresh?.state, effectiveTitle),
    toolName: fresh?.toolName
  }
}

/** Where an alerting workspace sits among bots/groups, using O(1) memoized indexes plus cross-store bot-owned fallback. */
export function readBotWorkspacePlace(
  state: AppState,
  workspaceId: string,
  options: ReadBotWorkspacePlaceOptions
): BotWorkspacePlace {
  if (!selectBotsEnabled(state)) {
    return null
  }
  const bots = readBots()
  const groups = readBotGroups()
  const hasOwners = bots.length > 0 || groups.length > 0
  const hasCrossStore = hasAnyCrossStoreLineage(state.crossStoreLineageByStoreKey)
  if (!hasOwners && !hasCrossStore) {
    return null
  }
  const owners: readonly BotHomeOwner[] =
    groups.length === 0 ? bots : bots.length === 0 ? groups : [...bots, ...groups]
  const { statuses } = options
  const matchOwner =
    bots.length > 0
      ? createBotOwnerMatcher(
          bots.map((bot) => {
            const storeKey = lineageStoreKeyOfRow({ id: '', hostId: bot.hostId })
            return {
              botId: bot.id,
              hostId: bot.hostId,
              installationId:
                storeKey !== undefined
                  ? selectLineageStoreInstallationId(state, statuses, storeKey)
                  : undefined
            }
          })
        )
      : null
  const folderAncestorsByIdentity = hasOwners
    ? selectFolderAncestorsByIdentity(state, statuses)
    : null
  const hasBotFolderAncestor = (identity: string): boolean => {
    const ancestors = folderAncestorsByIdentity?.get(identity)
    return ancestors !== undefined && ancestors.some((folder) => isHome(folder, owners))
  }

  const worktreeIndex = getWorktreeIndex(selectWorktreesByRepo(state))
  const folders = selectFolderWorkspaces(state)
  const folderIndex = folders && folders.length > 0 ? getFolderIndex(folders) : null

  const hasStampedOrRemoteBotAncestor = (startIdentity: string): boolean => {
    if (!hasCrossStore && !matchOwner) {
      return false
    }
    const parents = selectSidebarLineageParentIdentities(state, statuses)
    const seen = new Set<string>()
    let current: string | undefined = startIdentity
    while (current !== undefined && !seen.has(current)) {
      seen.add(current)
      const worktree = worktreeIndex.byIdentity.get(current)
      if (worktree) {
        if (worktree.botOwner && !isTopLevelBotWorkspace(worktree) && matchOwner?.(worktree)) {
          return true
        }
        if (hasCrossStore) {
          const storeKey = lineageStoreKeyOfRow(worktree)
          const raw =
            storeKey !== undefined
              ? state.crossStoreLineageByStoreKey?.[storeKey]?.[worktreeWorkspaceKey(worktree.id)]
              : undefined
          if (
            isCrossStoreWorkspaceLineage(raw) &&
            (!worktree.instanceId || raw.childInstanceId === worktree.instanceId) &&
            isCrossStoreParentBotOwned(raw)
          ) {
            return true
          }
        }
      }
      if (parents) {
        current = parents.get(current)
      } else {
        const edge = worktree ? state.worktreeLineageById[worktree.id] : undefined
        const parentId =
          worktree &&
          edge &&
          (!worktree.instanceId || edge.worktreeInstanceId === worktree.instanceId)
            ? composeWorktreeHostIdentity(
                worktree.hostId ?? LOCAL_EXECUTION_HOST_ID,
                edge.parentWorktreeId
              )
            : undefined
        const parentRow = parentId ? worktreeIndex.byIdentity.get(parentId) : undefined
        current =
          edge &&
          parentRow &&
          (!parentRow.instanceId || edge.parentWorktreeInstanceId === parentRow.instanceId)
            ? parentId
            : undefined
      }
    }
    return false
  }

  const placeOfFolder = (folder: FolderWorkspace): BotWorkspacePlace => {
    if (hasOwners && isHome(folder, owners)) {
      return 'home'
    }
    if (
      folder.botOwner &&
      !isTopLevelBotWorkspace(folder) &&
      matchOwner?.({ botOwner: folder.botOwner, hostId: getRepoExecutionHostId(folder) })
    ) {
      return 'below-home'
    }
    return hasBotFolderAncestor(getFolderWorkspaceHostIdentity(folder)) ? 'below-home' : null
  }
  const placeOfWorktree = (worktree: Worktree): BotWorkspacePlace => {
    if (worktree.botOwner && !isTopLevelBotWorkspace(worktree) && matchOwner?.(worktree)) {
      return 'below-home'
    }
    const identity = getWorktreeHostIdentity(worktree)
    return hasBotFolderAncestor(identity) || hasStampedOrRemoteBotAncestor(identity)
      ? 'below-home'
      : null
  }

  if (options?.executionHostId) {
    const exact = composeWorktreeHostIdentity(options.executionHostId, workspaceId)
    const exactFolder = folderIndex?.byIdentity.get(exact)
    if (exactFolder) {
      return placeOfFolder(exactFolder)
    }
    const exactWorktree = worktreeIndex.byIdentity.get(exact)
    return exactWorktree ? placeOfWorktree(exactWorktree) : null
  }

  const matchingFolders = folderIndex?.byKey.get(workspaceId) ?? EMPTY_FOLDERS
  const matchingWorktrees = worktreeIndex.byId.get(workspaceId) ?? EMPTY_WORKTREES
  return agreedBotWorkspacePlace([
    ...matchingFolders.map(placeOfFolder),
    ...matchingWorktrees.map(placeOfWorktree)
  ])
}
