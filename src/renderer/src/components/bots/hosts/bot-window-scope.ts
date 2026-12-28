import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { readBotListsRead, subscribeToBotLists } from '@/lib/bot-lists-read'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useCurrentWindowBotClaims } from '@/lib/workspace/ownership/window-ownership-client'
import {
  setVisibleWorktreeShortcutTargets,
  type VisibleWorktreeShortcutTarget
} from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { walkVisibleBotLines } from '../../../../../shared/bots/work/bot-line-lanes'
import type { BotSidebarEntry } from '../../../../../shared/bots/sidebar/bot-sidebar-entries'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getWorktreeLineageGroupKey } from '../../../../../shared/sidebar-list/sections/group-keys'
import {
  workspaceIdentityOf,
  type BotWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { botSidebarEntryKey, useHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { buildBotWindowShortcutTargets } from './bot-window-shortcut-targets'

export type UnresolvedBotWindowClaim = {
  readonly claim: BotWindowClaim
  readonly bot: Bot | null
}

/** Scope all listed bots and bot groups down to only those claimed by a popped-out bot window. */
export function scopeBotWindowItems(
  claims: readonly BotWindowClaim[],
  allBots: readonly Bot[],
  allGroups: readonly BotGroup[]
): {
  readonly bots: Bot[]
  readonly groups: BotGroup[]
} {
  if (claims.length === 0) {
    return { bots: [], groups: [] }
  }
  const claimedHomes = new Set(
    claims.map((claim) => workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
  )
  const claimedIds = new Set(claims.map((claim) => `${claim.hostId}|${claim.botId}`))
  const matches = (item: { hostId: Bot['hostId']; id: string; folderWorkspaceId: string }) =>
    claimedHomes.has(
      workspaceIdentityOf(item.hostId, folderWorkspaceKey(item.folderWorkspaceId))
    ) || claimedIds.has(`${item.hostId}|${item.id}`)
  return {
    bots: allBots.filter(matches),
    groups: allGroups.filter(matches)
  }
}

/** Claims in this bot window whose resolved entry is not yet present (for example an offline host). */
export function collectUnresolvedBotWindowClaims(
  claims: readonly BotWindowClaim[],
  scopedBots: readonly Bot[],
  savedEntries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[]
): UnresolvedBotWindowClaim[] {
  if (claims.length === 0) {
    return []
  }
  const resolvedHomes = new Set(
    savedEntries.map((entry) =>
      workspaceIdentityOf(
        entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId,
        folderWorkspaceKey(entry.home.id)
      )
    )
  )
  const unresolved: UnresolvedBotWindowClaim[] = []
  for (const claim of claims) {
    const homeId = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
    if (resolvedHomes.has(homeId)) {
      continue
    }
    const bot =
      scopedBots.find(
        (candidate) =>
          candidate.hostId === claim.hostId &&
          (candidate.id === claim.botId ||
            folderWorkspaceKey(candidate.folderWorkspaceId) === claim.homeWorkspaceKey)
      ) ?? null
    unresolved.push({ claim, bot })
  }
  return unresolved
}

/** True when a bot window has a claim that does not match any known bot (so it may be a bot group). */
export function hasUnmatchedBotClaim(
  claims: readonly BotWindowClaim[],
  allBots: readonly Bot[]
): boolean {
  if (claims.length === 0) {
    return false
  }
  const botHomes = new Set(
    allBots.map((bot) => workspaceIdentityOf(bot.hostId, folderWorkspaceKey(bot.folderWorkspaceId)))
  )
  const botIds = new Set(allBots.map((bot) => `${bot.hostId}|${bot.id}`))
  return claims.some(
    (claim) =>
      !botHomes.has(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)) &&
      !botIds.has(`${claim.hostId}|${claim.botId}`)
  )
}

/** Resolve scoped bots, groups, and host-down state for a popped-out bot or bot-tab window (pass-through in main). */
export function useBotWindowScopedLists(
  windowScoped: boolean,
  scopedClaimsOverride?: readonly BotWindowClaim[]
) {
  const currentBotClaims = useCurrentWindowBotClaims()
  const windowClaims = scopedClaimsOverride ?? currentBotClaims
  const allBots = useBots(true, 'roster')
  const needGroups = useMemo(
    // Orders are saved among all entries, so the groups in other windows count too.
    () => !scopedClaimsOverride || hasUnmatchedBotClaim(windowClaims, allBots),
    [scopedClaimsOverride, windowClaims, allBots]
  )
  const allGroups = useBotGroups(needGroups)
  const scoped = useMemo(
    () => (windowScoped ? scopeBotWindowItems(windowClaims, allBots, allGroups) : null),
    [windowScoped, windowClaims, allBots, allGroups]
  )
  const bots = scoped ? scoped.bots : allBots
  const groups = scoped ? scoped.groups : allGroups
  const workspaces = useBotHomeWorkspaces(allBots, allGroups)
  const allEntries = useHostKeyedBotSidebarEntries(allBots, allGroups, workspaces)
  const savedEntries = useMemo(() => {
    const here = scoped && new Set([...scoped.bots, ...scoped.groups].map(botSidebarEntryKey))
    return here ? allEntries.filter(({ id }) => here.has(id)) : allEntries
  }, [scoped, allEntries])
  const listsRead = useSyncExternalStore(subscribeToBotLists, readBotListsRead)
  const incomplete = !listsRead || allEntries.length < allBots.length + allGroups.length
  // Missing rows would come back above any others this wrote down, so then only the rows here are.
  const order = useMemo(
    () => (incomplete ? savedEntries : allEntries).map(({ id }) => id),
    [incomplete, savedEntries, allEntries]
  )
  const primaryClaim = windowScoped ? (windowClaims[0] ?? null) : null
  const primaryBotId = windowScoped ? (bots[0]?.id ?? primaryClaim?.botId) : undefined
  const primaryHostId = windowScoped
    ? (bots[0]?.hostId ?? primaryClaim?.hostId ?? LOCAL_EXECUTION_HOST_ID)
    : LOCAL_EXECUTION_HOST_ID
  const singleClaimHostDown = useBotHostDown(primaryHostId)
  const offlineStripDown = windowScoped && windowClaims.length === 1 ? singleClaimHostDown : null
  return {
    windowClaims,
    allBots,
    bots,
    groups,
    savedEntries,
    /** Also the entries in other windows, in saved order. */
    allEntries,
    /** The entries a folder change may place. */
    order,
    primaryBotId,
    primaryHostId,
    offlineStripDown
  }
}

export type BotWindowEntryWorkersHandler = (
  entryId: string,
  workers: readonly Worktree[] | null,
  /** Sidebar rows, or the bot page once chats are no longer listed under the name. */
  source?: 'sidebar' | 'page'
) => void

const pageShortcutListeners = new Set<() => void>()
let pageShortcutHandler: BotWindowEntryWorkersHandler | undefined

export function getBotWindowPageShortcutHandler(): BotWindowEntryWorkersHandler | undefined {
  return pageShortcutHandler
}

export function subscribeBotWindowPageShortcutHandler(listener: () => void): () => void {
  pageShortcutListeners.add(listener)
  return () => {
    pageShortcutListeners.delete(listener)
  }
}

function setBotWindowPageShortcutHandler(handler: BotWindowEntryWorkersHandler | undefined): void {
  if (pageShortcutHandler === handler) {
    return
  }
  pageShortcutHandler = handler
  for (const listener of pageShortcutListeners) {
    listener()
  }
}

function catalogStillLists(
  worktreesByRepo: AppState['worktreesByRepo'],
  folderWorkspaces: readonly FolderWorkspace[],
  worker: Worktree
): boolean {
  const identity = getWorktreeHostIdentity(worker)
  const scope = parseWorkspaceKey(worker.id)
  // Folder workers are synthetic rows. They live in folderWorkspaces, not worktreesByRepo.
  if (scope?.type === 'folder') {
    for (let index = 0; index < folderWorkspaces.length; index += 1) {
      const folder = folderWorkspaces[index]!
      if (
        folder.id === scope.folderWorkspaceId &&
        getFolderWorkspaceHostIdentity(folder) === identity
      ) {
        return !folder.isArchived
      }
    }
    return false
  }
  const rows = getIndexedWorktreesById(worktreesByRepo, worker.id)
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    if (getWorktreeHostIdentity(row) === identity) {
      return !row.isArchived
    }
  }
  return false
}

/** Drop saved rows the catalog no longer has. Survivors stay in the order the page last reported. */
function dropDepartedWorkers(
  worktreesByRepo: AppState['worktreesByRepo'],
  folderWorkspaces: readonly FolderWorkspace[],
  workersByEntryId: Map<string, readonly Worktree[]>
): boolean {
  let changed = false
  for (const [entryId, workers] of workersByEntryId) {
    let missing = false
    for (let index = 0; index < workers.length; index += 1) {
      if (!catalogStillLists(worktreesByRepo, folderWorkspaces, workers[index]!)) {
        missing = true
        break
      }
    }
    if (!missing) {
      continue
    }
    workersByEntryId.set(
      entryId,
      workers.filter((worker) => catalogStillLists(worktreesByRepo, folderWorkspaces, worker))
    )
    changed = true
  }
  return changed
}

/** Keep Cmd+1..9 and prev/next workspace cycling aligned with the ordered rows a bot window renders. */
export function useBotWindowShortcutTargetsSync(
  enabled: boolean,
  entries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[],
  collapsed: boolean
): BotWindowEntryWorkersHandler | undefined {
  const chatsOnMain = useAppStoreKey('settings', (settings) => settings?.botChatsOnMain === true)
  const stateRef = useRef<{
    enabled: boolean
    entries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[]
    collapsed: boolean
    chatsOnMain: boolean
    workersByEntryId: Map<string, readonly Worktree[]>
  }>({
    enabled,
    entries,
    collapsed,
    chatsOnMain,
    workersByEntryId: new Map()
  })

  const publish = useCallback(() => {
    const state = stateRef.current
    if (!state.enabled) {
      return
    }
    const targets: VisibleWorktreeShortcutTarget[] = []
    for (const entry of state.entries) {
      const homeKey = folderWorkspaceKey(entry.home.id)
      if (entry.kind === 'bot') {
        // Folded Bots hides sidebar rows. The page list stays up, so its workers stay targets.
        const workers =
          state.collapsed && !state.chatsOnMain ? [] : (state.workersByEntryId.get(entry.id) ?? [])
        targets.push(...buildBotWindowShortcutTargets(homeKey, entry.bot.hostId, workers))
      } else {
        targets.push({ id: homeKey, executionHostId: entry.group.hostId })
      }
    }
    setVisibleWorktreeShortcutTargets(targets)
  }, [])

  const onEntryWorkersChange = useCallback<BotWindowEntryWorkersHandler>(
    (entryId, workers, source = 'sidebar') => {
      const state = stateRef.current
      // The page lists the chats while the switch is on; the sidebar list does when it is off.
      if ((state.chatsOnMain ? 'page' : 'sidebar') !== source) {
        return
      }
      const { workersByEntryId } = state
      if (workers === null) {
        // The page list unmounts while a worker is in front. Keep the rows it reported.
        if (!state.chatsOnMain) {
          workersByEntryId.delete(entryId)
        }
      } else {
        workersByEntryId.set(entryId, workers)
      }
      publish()
    },
    [publish]
  )

  useLayoutEffect(() => {
    const current = stateRef.current
    // Before child effects, so the list that is mounting is the one allowed to publish.
    if (current.chatsOnMain !== chatsOnMain) {
      current.workersByEntryId.clear()
    }
    current.enabled = enabled
    current.entries = entries
    current.collapsed = collapsed
    current.chatsOnMain = chatsOnMain
  }, [chatsOnMain, enabled, entries, collapsed])

  useEffect(() => {
    setBotWindowPageShortcutHandler(enabled ? onEntryWorkersChange : undefined)
    return () => setBotWindowPageShortcutHandler(undefined)
  }, [enabled, onEntryWorkersChange])

  useEffect(() => {
    const current = stateRef.current
    current.enabled = enabled
    if (!enabled) {
      current.workersByEntryId.clear()
      return
    }
    publish()
    return () => {
      current.enabled = false
      setVisibleWorktreeShortcutTargets(null)
    }
  }, [enabled, entries, collapsed, chatsOnMain, publish])

  useEffect(() => {
    if (!enabled) {
      return
    }
    // Page unmount keeps the last report. A catalog departure must leave that report too.
    return subscribeAppStoreKeys(['worktreesByRepo', 'folderWorkspaces'], () => {
      const current = stateRef.current
      if (!current.enabled || !current.chatsOnMain) {
        return
      }
      const state = useAppStore.getState()
      const departed = dropDepartedWorkers(
        selectWorktreesByRepo(state),
        selectFolderWorkspaces(state),
        current.workersByEntryId
      )
      if (departed) {
        publish()
      }
    })
  }, [enabled, publish])

  return enabled ? onEntryWorkersChange : undefined
}

const EMPTY_SHORTCUT_WORKERS: readonly Worktree[] = []
const EMPTY_CHILD_IDS: string[] = []
const EMPTY_COLLAPSED_GROUPS: ReadonlySet<string> = new Set()

/** Report one bot entry's rendered workers when folded/offline and clean up on unmount. */
export function useBotEntryShortcutWorkersLifecycle(
  onShortcutWorkersChange: BotWindowEntryWorkersHandler | undefined,
  entryKey: string,
  listsUnderRow: boolean
): void {
  useEffect(() => {
    if (onShortcutWorkersChange && !listsUnderRow) {
      onShortcutWorkersChange(entryKey, EMPTY_SHORTCUT_WORKERS)
    }
  }, [onShortcutWorkersChange, entryKey, listsUnderRow])
  useEffect(() => {
    if (!onShortcutWorkersChange) {
      return
    }
    return () => onShortcutWorkersChange(entryKey, null)
  }, [onShortcutWorkersChange, entryKey])
}

/** Expand visible root lines with their uncollapsed descendants (matching AttachedWorktreeCards) and report them. */
export function useBotExpandedShortcutWorkersReport(
  onShortcutWorkersChange: BotWindowEntryWorkersHandler | undefined,
  entryKey: string,
  active: boolean,
  roots: readonly Worktree[] | null,
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
): void {
  const activeRoots = onShortcutWorkersChange && active && roots ? roots : EMPTY_SHORTCUT_WORKERS
  const childIds = useMemo(() => {
    if (activeRoots.length === 0 || lineageChildrenByParentIdentity.size === 0) {
      return EMPTY_CHILD_IDS
    }
    const seen = new Set<string>()
    const children: string[] = []
    const visit = (line: Worktree): void => {
      const identity = getWorktreeHostIdentity(line)
      if (seen.has(identity)) {
        return
      }
      seen.add(identity)
      for (const child of lineageChildrenByParentIdentity.get(identity) ?? []) {
        children.push(child.id)
        visit(child)
      }
    }
    for (const root of activeRoots) {
      visit(root)
    }
    return children.length > 0 ? children : EMPTY_CHILD_IDS
  }, [activeRoots, lineageChildrenByParentIdentity])
  const hasDescendants = childIds.length > 0
  const collapsedGroups = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    hasDescendants ? collapsedGroups : EMPTY_COLLAPSED_GROUPS
  )
  const childStatuses = useWorktreeActivityStatuses(childIds)
  const expanded = useMemo(() => {
    if (!hasDescendants) {
      return activeRoots
    }
    const visible: Worktree[] = []
    walkVisibleBotLines(
      activeRoots,
      (line) => lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? [],
      getWorktreeHostIdentity,
      {
        isCollapsed: (line) => collapsedGroups.has(getWorktreeLineageGroupKey(line)),
        needsYou: (line) => childStatuses.get(line.id) === 'permission',
        onVisit: (line) => visible.push(line)
      }
    )
    return visible
  }, [hasDescendants, activeRoots, lineageChildrenByParentIdentity, collapsedGroups, childStatuses])

  useEffect(() => {
    if (onShortcutWorkersChange && active) {
      onShortcutWorkersChange(entryKey, expanded)
    }
  }, [onShortcutWorkersChange, entryKey, active, expanded])
}
