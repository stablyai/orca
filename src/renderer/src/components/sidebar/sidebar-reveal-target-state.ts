// "Reveal current" over the app's own state: the store, and the bot and group lists.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  selectLineageStoreInstallationId,
  selectSidebarChildrenByParentIdentity
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeMap
} from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { SEAM_FRONT_TAB_FIELDS, selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { readBotHostIds, readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isBotHostDown } from '@/lib/bot-host-views'
import { readBotGroups, subscribeToBotGroupChanges } from '@/lib/bot-group-catalog-snapshot'
import { withKeptBotHomes } from '@/lib/bot-host-kept-homes'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { getHostKeyedBotSidebarEntries } from '@/components/bots/bot-sidebar-entry-keys'
import { getKnownSidebarWorktreeById } from '@/components/sidebar/worktree-list/navigation/folder-reveal'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { lineageStoreKeyOfRow } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  canHidePoppedOut,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { botSidebarHostShown } from '../../../../shared/bots/bot-sidebar-host-filter'
import {
  isSharedBotHost,
  subscribeSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  buildBotWorkerOwners,
  resolveSidebarRevealTarget,
  resolveSidebarWorkspaceOwner,
  type BotWorkerOwnership,
  type SidebarRevealNoneReason,
  type SidebarRevealOwner,
  type SidebarRevealTarget,
  type SidebarWorkspaceOwner,
  type SidebarWorkspaceOwnerInputs
} from '../../../../shared/sidebar-list/sidebar-reveal-target'

const REVEAL_TARGET_FIELDS = [
  ...SEAM_FRONT_TAB_FIELDS,
  'activeWorkspaceExecutionHostId',
  'settings',
  'orcaProfileAuthStatus',
  'hideBotCreatedWorkspaces',
  'botSidebarView',
  'botsVisibleHostIds',
  'folderWorkspaces',
  'worktreesByRepo',
  'worktreeLineageById',
  'crossStoreLineageByStoreKey',
  'workspaceLineageByChildKey',
  'ownLineageInstallationId',
  'removedRuntimeEnvironmentIds'
] as const
type RevealTargetState = Pick<AppState, (typeof REVEAL_TARGET_FIELDS)[number]>

type OwnerEntry = {
  kind: 'bot' | 'group'
  entryKey: string
  home: FolderWorkspace
  botId?: string
  paused: boolean
  hostId: ExecutionHostId
}

const NO_WORKER_OWNERS: ReadonlyMap<string, BotWorkerOwnership> = new Map()

let lastEntries: { inputs: readonly unknown[]; entries: OwnerEntry[] } | null = null
let lastWorkerOwners: {
  inputs: readonly unknown[]
  owners: ReadonlyMap<string, BotWorkerOwnership>
} | null = null

function sameInputs(previous: readonly unknown[] | undefined, next: readonly unknown[]): boolean {
  return previous !== undefined && next.every((input, index) => input === previous[index])
}

// Rebuilt only when the lists change, not on every store write.
function ownerEntries(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  folderWorkspaces: readonly FolderWorkspace[],
  hostIds: readonly ExecutionHostId[]
): OwnerEntry[] {
  const inputs = [bots, groups, folderWorkspaces, hostIds]
  if (lastEntries && sameInputs(lastEntries.inputs, inputs)) {
    return lastEntries.entries
  }
  const entries =
    bots.length === 0 && groups.length === 0
      ? []
      : getHostKeyedBotSidebarEntries(
          bots,
          groups,
          withKeptBotHomes(folderWorkspaces, hostIds, bots)
        ).map((entry) => ({
          kind: entry.kind,
          entryKey: entry.id,
          home: entry.home,
          ...(entry.kind === 'bot' ? { botId: entry.bot.id } : {}),
          paused: entry.kind === 'bot' && entry.bot.paused,
          hostId: entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
        }))
  lastEntries = { inputs, entries }
  return entries
}

// The sidebar's lineage is read only while a bot could list a worker: some bot, bots on, and
// Hide bot workspaces on (the Projects list's own rule, useBotHiddenWorktreeIdentities).
function workerOwners(
  state: RevealTargetState,
  statuses: RuntimeStatuses,
  entries: readonly OwnerEntry[],
  routed: boolean
): ReadonlyMap<string, BotWorkerOwnership> {
  if (!routed || !entries.some((entry) => entry.kind === 'bot')) {
    return NO_WORKER_OWNERS
  }
  const childrenByParent = selectSidebarChildrenByParentIdentity(state, statuses)
  const worktreesByRepo = selectWorktreesByRepo(state)
  const folders = selectFolderWorkspaces(state) ?? []
  const installationIds = entries.map((entry) => {
    const storeKey = lineageStoreKeyOfRow({ id: '', hostId: entry.hostId })
    return storeKey !== undefined
      ? selectLineageStoreInstallationId(state, statuses, storeKey)
      : undefined
  })
  const installationKey = installationIds.map((id) => id ?? '').join('\n')
  const inputs = [entries, childrenByParent, worktreesByRepo, folders, installationKey]
  if (lastWorkerOwners && sameInputs(lastWorkerOwners.inputs, inputs)) {
    return lastWorkerOwners.owners
  }
  const rows = [
    ...getIndexedAllWorktrees(worktreesByRepo),
    ...folders.map((folder) => getFolderWorkspaceWorktree(folder))
  ]
  const owners = buildBotWorkerOwners(
    entries.map((entry, index) => ({
      ...entry,
      installationId: installationIds[index],
      hidden: false,
      hostDown: false
    })),
    childrenByParent,
    rows
  )
  lastWorkerOwners = { inputs, owners }
  return owners
}

function ownerInputs(
  state: RevealTargetState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[],
  groups: readonly BotGroup[]
): SidebarWorkspaceOwnerInputs {
  const entries = ownerEntries(bots, groups, selectFolderWorkspaces(state) ?? [], readBotHostIds())
  const botsEnabled = selectBotsEnabled(state)
  const hideBotCreatedWorkspaces = state.hideBotCreatedWorkspaces !== false
  const hidePausedBots = state.botSidebarView?.hidePausedBots === true
  const hideShared = state.botSidebarView?.hideSharedBots === true
  const hidePoppedOut = state.botSidebarView?.hidePoppedOutBots === true && canHidePoppedOut()
  const visibleHostIds = state.botsVisibleHostIds ?? null
  const owners: SidebarRevealOwner[] = entries.map((entry) => ({
    kind: entry.kind,
    entryKey: entry.entryKey,
    home: entry.home,
    hidden:
      (hidePausedBots && entry.paused) ||
      (hideShared && entry.kind === 'bot' && isSharedBotHost(entry.hostId)) ||
      (hidePoppedOut &&
        getWorkspaceMarkerWindowKey(folderWorkspaceKey(entry.home.id), entry.hostId) !== null) ||
      !botSidebarHostShown(entry.hostId, visibleHostIds, isSharedBotHost),
    hostDown: isBotHostDown(entry.hostId)
  }))
  return {
    botsEnabled,
    hideBotCreatedWorkspaces,
    owners,
    workerOwners: workerOwners(state, statuses, entries, botsEnabled && hideBotCreatedWorkspaces)
  }
}

function activeIsArchived(state: RevealTargetState, workspaceId: string): boolean {
  const worktreesByRepo = selectWorktreesByRepo(state)
  return (
    getKnownSidebarWorktreeById(
      workspaceId,
      getIndexedWorktreeMap(worktreesByRepo),
      selectFolderWorkspaces(state) ?? [],
      getIndexedAllWorktrees(worktreesByRepo),
      state.activeWorkspaceExecutionHostId
    )?.isArchived === true
  )
}

function targetFrom(
  state: RevealTargetState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[],
  groups: readonly BotGroup[]
): SidebarRevealTarget {
  const activeWorkspaceId = getActiveSidebarWorkspaceId(
    state.activeWorkspaceKey,
    state.activeWorktreeId
  )
  return resolveSidebarRevealTarget({
    ...ownerInputs(state, statuses, bots, groups),
    activeView: state.activeView,
    activeWorkspaceId,
    activeHostId: state.activeWorkspaceExecutionHostId ?? null,
    frontTab: selectFrontTab(state),
    activeIsArchived: activeWorkspaceId ? activeIsArchived(state, activeWorkspaceId) : false
  })
}

/** What "Reveal current" points at right now, for a click or a command. */
export function readSidebarRevealTarget(): SidebarRevealTarget {
  return targetFrom(useAppStore.getState(), readRuntimeStatuses(), readBots(), readBotGroups())
}

export function subscribeToSidebarRevealTarget(listener: () => void): () => void {
  const stops = [
    subscribeAppStoreKeys(REVEAL_TARGET_FIELDS, listener),
    appRuntimeStatusSubscriptions().subscribeStatuses(listener),
    subscribeToBotChanges(listener),
    subscribeToBotGroupChanges(listener),
    subscribeSharedBotHosts(listener),
    subscribeWindowOwnershipSnapshot(listener)
  ]
  return () => stops.forEach((stop) => stop())
}

/** Which section lists a workspace, for reveals that name one (activation, rename). */
export function readSidebarWorkspaceOwner(
  workspaceId: string,
  hostId: ExecutionHostId | null | undefined
): SidebarWorkspaceOwner {
  return resolveSidebarWorkspaceOwner(
    ownerInputs(useAppStore.getState(), readRuntimeStatuses(), readBots(), readBotGroups()),
    workspaceId,
    hostId ?? null
  )
}

function readSidebarRevealUnavailableReason(): SidebarRevealNoneReason | null {
  const target = readSidebarRevealTarget()
  return target.section === 'none' ? target.reason : null
}

/** Why "Reveal current" has nothing to show, or null when it does. Reads the lists as already
 *  loaded; it never starts a bot read of its own. */
export function useSidebarRevealUnavailableReason(): SidebarRevealNoneReason | null {
  return useSyncExternalStore(
    subscribeToSidebarRevealTarget,
    readSidebarRevealUnavailableReason,
    readSidebarRevealUnavailableReason
  )
}
