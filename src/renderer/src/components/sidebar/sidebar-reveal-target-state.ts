// "Reveal current" over the app's own state: the store, and the bot and group lists.
import { useCallback, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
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
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { readBotHostIds, readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isBotHostDown } from '@/lib/bot-host-views'
import { readBotGroups, subscribeToBotGroupChanges } from '@/lib/bot-group-catalog-snapshot'
import { readBotListsRead } from '@/lib/bot-lists-read'
import { withKeptBotHomes } from '@/lib/bots/hosts/bot-host-kept-homes'
import { selectBotsListed, selectProjectsListed } from './sidebar-section-visibility'
import { getHostKeyedBotSidebarEntries } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import {
  hydrateBotPins,
  readBotPins,
  useBotPins
} from '@/components/bots/sidebar/ordering/bot-pins'
import { askSet } from '@/lib/bot-catalog-attention'
import { getKnownSidebarWorktreeById } from '@/components/sidebar/worktree-list/navigation/folder-reveal'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { lineageStoreKeyOfRow } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import { canHidePoppedOut } from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import {
  botSidebarHostShown,
  type HostedEntry
} from '../../../../shared/bots/sidebar/bot-sidebar-host-filter'
import type { VisibleWorkspaceHostIds } from '../../../../shared/ui-chrome/ui-chrome-types'
import { readEffectiveBotsVisibleHostIds } from '@/components/bots/sidebar/hosts/bot-sidebar-host-state'
import {
  isSharedBotHost,
  readSharedBotHosts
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

const NO_WORKER_OWNERS: ReadonlyMap<string, BotWorkerOwnership> = new Map()

let lastEntries: {
  inputs: readonly unknown[]
  entries: SidebarRevealOwner[]
  hostedEntries: HostedEntry[]
} | null = null
let lastEffectiveHostFilter: {
  inputs: readonly unknown[]
  visibleHostIds: VisibleWorkspaceHostIds
} | null = null
let lastWorkerOwners: {
  entries: readonly SidebarRevealOwner[]
  worktreeMap: AppState['worktreesByRepo']
  childrenByParent: ReturnType<typeof selectSidebarChildrenByParentIdentity>
  owners: ReadonlyMap<string, BotWorkerOwnership>
  installations: ReadonlyMap<string, string | undefined>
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
): { entries: SidebarRevealOwner[]; hostedEntries: HostedEntry[] } {
  const inputs = [bots, groups, folderWorkspaces, hostIds]
  if (lastEntries && sameInputs(lastEntries.inputs, inputs)) {
    return lastEntries
  }
  const resolved =
    bots.length === 0 && groups.length === 0
      ? []
      : getHostKeyedBotSidebarEntries(
          bots,
          groups,
          withKeptBotHomes(folderWorkspaces, hostIds, bots)
        )
  const entries = resolved.map((entry) => ({
    kind: entry.kind,
    entryKey: entry.id,
    home: entry.home,
    ...(entry.kind === 'bot' ? { botId: entry.bot.id } : {}),
    paused: entry.kind === 'bot' && entry.bot.paused,
    hostId: entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
  }))
  lastEntries = { inputs, entries, hostedEntries: resolved }
  return lastEntries
}

// Rebuilt only when host, catalog, or filter inputs change, not on every store write.
function effectiveBotsVisibleHostIds(
  state: AppState,
  statuses: RuntimeStatuses,
  hostedEntries: readonly HostedEntry[]
): VisibleWorkspaceHostIds {
  const visibleHostIds = state.botsVisibleHostIds ?? null
  if (visibleHostIds === null) {
    lastEffectiveHostFilter = null
    return null
  }
  const listsRead = readBotListsRead()
  const inputs = [
    visibleHostIds,
    hostedEntries,
    listsRead,
    readSharedBotHosts(),
    state.repos,
    state.settings,
    state.sshTargetLabels,
    state.sshConnectionStates,
    state.runtimeEnvironments,
    statuses
  ]
  if (lastEffectiveHostFilter && sameInputs(lastEffectiveHostFilter.inputs, inputs)) {
    return lastEffectiveHostFilter.visibleHostIds
  }
  const resolved = readEffectiveBotsVisibleHostIds({
    state,
    statuses,
    entries: hostedEntries,
    listsRead,
    isShared: isSharedBotHost
  })
  lastEffectiveHostFilter = { inputs, visibleHostIds: resolved }
  return resolved
}

// A host can change installations without changing its bots.
function installationsMatch(
  state: AppState,
  statuses: RuntimeStatuses,
  installations: ReadonlyMap<string, string | undefined>
): boolean {
  for (const [key, id] of installations) {
    if (selectLineageStoreInstallationId(state, statuses, key) !== id) {
      return false
    }
  }
  return true
}

// The sidebar's lineage is read only while a bot could list a worker: some bot, bots on, and
// Hide bot workspaces on (the Projects list's own rule, useBotHiddenWorktreeIdentities).
function workerOwnerReader(
  state: AppState,
  statuses: RuntimeStatuses,
  entries: readonly SidebarRevealOwner[]
): SidebarWorkspaceOwnerInputs['getWorkerOwners'] {
  const worktreesByRepo = selectWorktreesByRepo(state)
  // Release an old catalog even when the current home needs no worker lookup.
  if (
    lastWorkerOwners &&
    (lastWorkerOwners.entries !== entries || lastWorkerOwners.worktreeMap !== worktreesByRepo)
  ) {
    lastWorkerOwners = null
  }
  const previous = lastWorkerOwners
  return () => {
    if (!entries.some((entry) => entry.kind === 'bot')) {
      return NO_WORKER_OWNERS
    }
    const childrenByParent = selectSidebarChildrenByParentIdentity(state, statuses)
    if (
      previous &&
      previous.childrenByParent === childrenByParent &&
      installationsMatch(state, statuses, previous.installations)
    ) {
      return previous.owners
    }
    const folders = selectFolderWorkspaces(state) ?? []
    const rows = [
      ...getIndexedAllWorktrees(worktreesByRepo),
      ...folders.map((folder) => getFolderWorkspaceWorktree(folder))
    ]
    const bots: SidebarRevealOwner[] = []
    const installations = new Map<string, string | undefined>()
    for (const entry of entries) {
      if (entry.kind !== 'bot') {
        continue
      }
      const key = lineageStoreKeyOfRow({ id: '', hostId: entry.hostId })
      if (key !== undefined && !installations.has(key)) {
        installations.set(key, selectLineageStoreInstallationId(state, statuses, key))
      }
      const installationId = key === undefined ? undefined : installations.get(key)
      bots.push({ ...entry, installationId })
    }
    const owners = buildBotWorkerOwners(bots, childrenByParent, rows)
    lastWorkerOwners = {
      entries,
      worktreeMap: worktreesByRepo,
      childrenByParent,
      owners,
      installations
    }
    return owners
  }
}

function ownerInputs(
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  pins = readBotPins()
): SidebarWorkspaceOwnerInputs {
  const { entries, hostedEntries } = ownerEntries(
    bots,
    groups,
    selectFolderWorkspaces(state) ?? [],
    readBotHostIds()
  )
  const botsEnabled = selectBotsListed(state)
  const hideBotCreatedWorkspaces =
    state.hideBotCreatedWorkspaces !== false || !selectProjectsListed(state)
  const hidePausedBots = state.botSidebarView?.hidePausedBots === true
  const hideShared = state.botSidebarView?.hideSharedBots === true
  const hidePoppedOut = state.botSidebarView?.hidePoppedOutBots === true && canHidePoppedOut()
  const visibleHostIds = effectiveBotsVisibleHostIds(state, statuses, hostedEntries)
  return {
    botsEnabled,
    hideBotCreatedWorkspaces,
    owners: entries,
    isHidden: (entry) =>
      (hidePausedBots && entry.paused && !askSet(pins.keys).has(entry.entryKey)) ||
      (hideShared && entry.kind === 'bot' && isSharedBotHost(entry.hostId)) ||
      (hidePoppedOut &&
        getWorkspaceMarkerWindowKey(folderWorkspaceKey(entry.home.id), entry.hostId) !== null) ||
      !botSidebarHostShown(entry.hostId, visibleHostIds, isSharedBotHost),
    isHostDown: isBotHostDown,
    getWorkerOwners: workerOwnerReader(state, statuses, entries)
  }
}

function activeIsArchived(state: AppState, workspaceId: string): boolean {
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
  state: AppState,
  statuses: RuntimeStatuses,
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  pins = readBotPins()
): SidebarRevealTarget {
  const activeWorkspaceId = getActiveSidebarWorkspaceId(
    state.activeWorkspaceKey,
    state.activeWorktreeId
  )
  const target = resolveSidebarRevealTarget({
    ...ownerInputs(state, statuses, bots, groups, pins),
    activeView: state.activeView,
    activeWorkspaceId,
    activeHostId: state.activeWorkspaceExecutionHostId ?? null,
    frontTab: selectFrontTab(state),
    activeIsArchived: activeWorkspaceId ? activeIsArchived(state, activeWorkspaceId) : false
  })
  return target.section === 'projects' && !selectProjectsListed(state)
    ? { section: 'none', reason: 'projects-hidden' }
    : target
}

/** What "Reveal current" points at right now, for a click or a command. */
export function readSidebarRevealTarget(): SidebarRevealTarget {
  // Can come before any list has loaded the saved pins.
  hydrateBotPins()
  return targetFrom(useAppStore.getState(), readRuntimeStatuses(), readBots(), readBotGroups())
}

/** Which section lists a workspace, for reveals that name one (activation, rename). */
export function readSidebarWorkspaceOwner(
  workspaceId: string,
  hostId: ExecutionHostId | null | undefined
): SidebarWorkspaceOwner {
  hydrateBotPins()
  return resolveSidebarWorkspaceOwner(
    ownerInputs(useAppStore.getState(), readRuntimeStatuses(), readBots(), readBotGroups()),
    workspaceId,
    hostId ?? null
  )
}

function subscribeToBotLists(listener: () => void): () => void {
  const stopBots = subscribeToBotChanges(listener)
  const stopGroups = subscribeToBotGroupChanges(listener)
  return () => {
    stopBots()
    stopGroups()
  }
}

const readBotListsVersion = (): readonly [readonly Bot[], readonly BotGroup[]] => {
  const bots = readBots()
  const groups = readBotGroups()
  if (!lastLists || lastLists[0] !== bots || lastLists[1] !== groups) {
    lastLists = [bots, groups]
  }
  return lastLists
}
let lastLists: readonly [readonly Bot[], readonly BotGroup[]] | null = null

/** Why "Reveal current" has nothing to show, or null when it does. Reads the lists as already
 *  loaded; it never starts a bot read of its own. */
export function useSidebarRevealUnavailableReason(): SidebarRevealNoneReason | null {
  const [bots, groups] = useSyncExternalStore(
    subscribeToBotLists,
    readBotListsVersion,
    readBotListsVersion
  )
  const pins = useBotPins(true)
  const select = useCallback(
    (state: AppState, statuses: RuntimeStatuses): SidebarRevealNoneReason | null => {
      const target = targetFrom(state, statuses, bots, groups, pins)
      return target.section === 'none' ? target.reason : null
    },
    [bots, groups, pins]
  )
  return useAppStoreWithHostStatuses(select)
}
