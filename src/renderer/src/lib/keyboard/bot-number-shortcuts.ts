import { useAppStore } from '@/store/index'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  readBotHostIds,
  readBotHostState,
  readBotItemsNeedingOwner,
  readBotPairedServerAsk,
  readBots
} from '@/lib/bot-catalog-snapshot'
import { readBotHostDown } from '@/lib/bot-host-views'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { openBotHomeTabById } from '@/lib/bot-catalog'
import {
  getHostKeyedBotSidebarEntries,
  poppedOutBotEntryKeys
} from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { botRefKey } from '@/lib/bot-hosts'
import { withKeptBotHomes } from '@/lib/bots/hosts/bot-host-kept-homes'
import { askSet } from '@/lib/bot-catalog-attention'
import { readBotOthersWorkScope } from '@/lib/bot-own-work'
import { botStatusWorkers } from '#shared/bots/sharing/bot-others-work'
import {
  arrangePins,
  hydrateBotPins,
  readBotPins
} from '@/components/bots/sidebar/ordering/bot-pins'
import { readBotFolderLayout } from '@/components/bots/folders/bot-folder-storage'
import {
  folderLayoutHere,
  withoutFoldersElsewhere
} from '@/components/bots/folders/bot-folder-partial-view'
import { arrangeFolders } from '@/components/bots/folders/bot-sidebar-folders'
import { readPublishedBotNeedsYou } from '@/components/bots/needs-you/bot-needs-you-published'
import { selectWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import {
  canHidePoppedOut,
  isMainWindow,
  isSecondaryAppWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  createDisconnectedWorkspacesSelector,
  NO_DISCONNECTED_WORKSPACES
} from '@/lib/workspace/ownership/worktree-host-disconnected'
import {
  isSharedBotHost,
  readSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { sidebarSectionVisibility } from '@/lib/sidebar-section-visibility'
import {
  readBotWorkerStatus,
  selectBotStoreInstallationId,
  selectStampedBotWorktrees,
  workerStampsFor
} from '@/components/bots/work/use-bot-worker-statuses'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { filterBotSidebarEntriesByHost } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import {
  arrangeBotSidebarEntries,
  withoutPoppedOutBots,
  withoutSharedBots,
  type BotSidebarEntryActivity
} from '#shared/bots/sidebar/bot-sidebar-view'
import {
  botPreviewFacts,
  botPreviewSignal,
  rankBotsForPreview,
  type BotPreviewSignal
} from '#shared/bots/sidebar/bot-collapsed-preview'
import { botGroupStatus } from '#shared/bots/groups/bot-group-status'
import { getBotWorkerWorktrees } from '#shared/bots/workspaces/bot-homes'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotSidebarEntry } from '#shared/bots/sidebar/bot-sidebar-entries'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import type { Worktree } from '#shared/worktree/types'

type BotNumberTarget = { kind: 'bot'; bot: Bot } | { kind: 'group'; group: BotGroup }
type SidebarEntry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
type BotEntry = Extract<SidebarEntry, { kind: 'bot' }>
type AppSnapshot = ReturnType<typeof useAppStore.getState>

const HOST_DOWN_MARKS = { offline: 'o', connecting: 'c', full: 'f' } as const

// The sidebar publishes the rows it draws, so digits address exactly what it shows; null means it isn't mounted.
let publishedTargets: readonly BotNumberTarget[] | null = null
// Each new selection owns the open it starts, so a slow older one can't replace what the owner picked next.
let activationSeq = 0

export function setVisibleBotShortcutTargets(targets: readonly BotNumberTarget[] | null): void {
  publishedTargets = targets
}

type EntryInfo = {
  own: WorktreeStatus
  /** The reader's own workers, whose activity orders the row (all workers for a group). */
  workers: readonly Worktree[]
  /** The statuses of those workers and of elsewhere workers, which attention reads. */
  workerStatuses: WorktreeStatus[]
}

/** Mirrors useBotHomeWorkers without React hooks. */
function readEntryInfos(state: AppSnapshot, entries: readonly SidebarEntry[]): Map<string, EntryInfo> {
  const childrenByParent = selectSidebarChildrenByParentIdentity(
    state,
    state.runtimeStatusByEnvironmentId
  )
  const stampedRows = selectStampedBotWorktrees(state)
  const runtimeStatuses = readRuntimeStatuses()
  const workersByEntry = new Map<string, readonly Worktree[]>()
  const workerIds = new Set<string>()
  for (const entry of entries) {
    const bot = entry.kind === 'bot' ? entry.bot : null
    const workers = getBotWorkerWorktrees(
      entry.home,
      childrenByParent,
      bot
        ? workerStampsFor(stampedRows, {
            botId: bot.id,
            hostId: bot.hostId,
            installationId: selectBotStoreInstallationId(
              state,
              state.runtimeStatusByEnvironmentId,
              bot.hostId
            )
          })
        : undefined
    ).childWorktrees
    const statusWorkers = bot
      ? botStatusWorkers(
          workers,
          (worker) => ({ id: worker.id, hostId: worker.hostId }),
          bot.hostId,
          readBotOthersWorkScope(bot)
        )
      : workers
    workersByEntry.set(entry.id, statusWorkers)
    for (const worker of statusWorkers) {
      workerIds.add(worker.id)
    }
  }
  const ids = [...workerIds]
  const statusById = new Map<string, WorktreeStatus>()
  for (const id of ids) {
    statusById.set(id, readBotWorkerStatus(state, id))
  }
  const down =
    ids.length > 0
      ? createDisconnectedWorkspacesSelector(ids)(state, runtimeStatuses)
      : NO_DISCONNECTED_WORKSPACES
  const infos = new Map<string, EntryInfo>()
  for (const entry of entries) {
    const workers = workersByEntry.get(entry.id) ?? []
    infos.set(entry.id, {
      own: selectWorktreeActivityStatus(state, folderWorkspaceKey(entry.home.id)),
      workers,
      workerStatuses: workers.map((worker) =>
        down.has(worker.id) ? 'inactive' : (statusById.get(worker.id) ?? 'inactive')
      )
    })
  }
  return infos
}

/** Mirrors the sidebar's activity facts and sleeping test without React hooks. */
function botActivity(
  state: AppSnapshot,
  entry: SidebarEntry,
  context: {
    activeWorkspaceId: string | null
    pinKeys: ReadonlySet<string>
    poppedOutKeys: ReadonlySet<string>
    smartSort: boolean
  },
  info: EntryInfo
): BotSidebarEntryActivity {
  const home = entry.home
  const homeKey = folderWorkspaceKey(home.id)
  const activityStamps = {
    worktreeActivityStamps: state.worktreeActivityStamps,
    folderActivityStamps: state.folderActivityStamps
  }
  const activityAt = Math.max(
    selectWorkspaceLastActivityAt(
      state.folderActivityStamps,
      home,
      getFolderWorkspaceHostIdentity(home)
    ),
    entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0,
    ...info.workers.map((worker) =>
      selectWorkspaceLastActivityAt(selectActivityStampsFor(activityStamps, worker.id), worker)
    )
  )
  if (entry.kind === 'group') {
    const room = context.smartSort
      ? botGroupStatus(entry.group, state.agentStatusByPaneKey, Date.now())
      : null
    const facts = botPreviewFacts({
      own: info.own,
      workspaces: room ? [...info.workerStatuses, room] : info.workerStatuses,
      homeUnread: home.isUnread,
      paused: false
    })
    return { signal: botPreviewSignal(facts), activityAt, asleep: false }
  }
  const { bot } = entry
  const hostDown = readBotHostDown(bot.hostId)
  const hostLive = !bot.paused && readBotHostState(bot.hostId) === 'live'
  const needsYou = hostLive && (readBotItemsNeedingOwner(bot) ?? 0) > 0
  const pairedAsk = hostLive && readBotPairedServerAsk(bot)
  const facts = botPreviewFacts({
    own: info.own,
    workspaces: info.workerStatuses,
    homeUnread: home.isUnread,
    paused: bot.paused
  })
  const attention = facts.attention || needsYou
  // Agent Activity ranks what the row shows: a down host's cached marks rank as quiet.
  const signal = hostDown
    ? null
    : pairedAsk
      ? 'attention'
      : botPreviewSignal({ ...facts, attention })
  const pending = (readPublishedBotNeedsYou(botRefKey(bot)) ?? 0) > 0
  // Keep the open bot, any pinned one and any popped-out bot visible, as the sidebar does.
  const sleeping =
    signal !== 'attention' &&
    botPreviewSignal({ ...facts, attention }) === null &&
    !context.poppedOutKeys.has(entry.id) &&
    !context.pinKeys.has(entry.id) &&
    (bot.paused || !pending)
  const away = context.activeWorkspaceId !== homeKey
  return { signal, activityAt, asleep: sleeping && away }
}

type FallbackPreviewFact = ReturnType<typeof botPreviewFacts> & {
  bot: Bot
  home: FolderWorkspace
  attention: boolean
  sortSignal: BotPreviewSignal
  hostDown: ReturnType<typeof readBotHostDown>
}

/** Mirrors useBotPreviewFacts for the folded Bots header's ranking. */
function previewFactFor(entry: BotEntry, info: EntryInfo): FallbackPreviewFact {
  const { bot, home } = entry
  const facts = botPreviewFacts({
    own: info.own,
    workspaces: info.workerStatuses,
    homeUnread: home.isUnread,
    paused: bot.paused
  })
  const down = readBotHostDown(bot.hostId)
  const mark = down
    ? HOST_DOWN_MARKS[down]
    : bot.paused || readBotHostState(bot.hostId) !== 'live'
      ? '-'
      : (readBotItemsNeedingOwner(bot) ?? 0) > 0
        ? 'a'
        : readBotPairedServerAsk(bot)
          ? 'p'
          : '-'
  const attention = facts.attention || mark === 'a'
  const sortSignal: BotPreviewSignal = down
    ? null
    : mark === 'p'
      ? 'attention'
      : botPreviewSignal({ ...facts, attention })
  return { ...facts, bot, home, attention, sortSignal, hostDown: down }
}

/** The mounted section's effective fold: saved fold, not standalone, not a tab window, no search open. */
function isBotsSectionCollapsed(state: AppSnapshot): boolean {
  if (!state.collapsedGroups.has(BOTS_GROUP_KEY) || isTabWindow()) {
    return false
  }
  const visibility = sidebarSectionVisibility(state.settings, selectBotsEnabled(state))
  const sectionsShown = !selectSidebarShowingAgents(state)
  const standalone = sectionsShown && !visibility.projects && !visibility.threads
  return !standalone
}

/** The Bots section's rows in the order it draws them, computed when the sidebar isn't mounted. */
function computeOrderedTargets(): BotNumberTarget[] {
  const state = useAppStore.getState()
  // Pins live in memory only; load them once before the fallback reads them.
  hydrateBotPins()
  const view = state.botSidebarView
  const bots = readBots()
  const groups = readBotGroups()
  // Kept homes of paired servers stay listed after a restart while the server is away.
  const homes = withKeptBotHomes(
    selectFolderWorkspaces(state) ?? [],
    readBotHostIds(),
    bots
  )
  const rawEntries = getHostKeyedBotSidebarEntries(bots, groups, homes)
  const anyShared = readSharedBotHosts().length > 0
  const isShared = (hostId: Parameters<typeof isSharedBotHost>[0]): boolean =>
    anyShared && isSharedBotHost(hostId)
  const pinKeys = askSet(readBotPins().keys)
  const poppedOutKeys = poppedOutBotEntryKeys(rawEntries, getWindowOwnershipIndex())
  const canHidePoppedOutNow = canHidePoppedOut()
  // Same filter order as the sidebar: Hosts, shared, popped out, then the view's own filters.
  const entries = withoutPoppedOutBots(
    withoutSharedBots(
      filterBotSidebarEntriesByHost(
        // A pinned bot outlasts Hide paused.
        rawEntries.map((entry) =>
          entry.kind === 'bot' && pinKeys.has(entry.id)
            ? { ...entry, bot: { ...entry.bot, paused: false } }
            : entry
        ),
        state.botsVisibleHostIds,
        isShared
      ),
      view,
      (entry) => entry.kind === 'bot' && isShared(entry.bot.hostId)
    ),
    canHidePoppedOutNow ? view : { ...view, hidePoppedOutBots: false },
    (entry) => poppedOutKeys.has(entry.id)
  )
  const infos = readEntryInfos(state, entries)
  const context = {
    activeWorkspaceId: selectSidebarCycleOrigin(state),
    pinKeys,
    poppedOutKeys,
    smartSort: view.sortBy === 'smart'
  }
  // Pinned bots are ordered as unpaused copies (to outlast Hide paused), but drawn and ranked as the
  // original records, as useBotSidebarArrangement restores them.
  const originalById = new Map(rawEntries.map((entry) => [entry.id, entry]))
  const arranged = arrangeBotSidebarEntries(entries, view, (entry) =>
    botActivity(state, entry, context, infos.get(entry.id)!)
  ).map((entry) => originalById.get(entry.id) ?? entry)
  // Mirror use-bot-sidebar-list: folders fold/reorder the arranged rows, then pins lift and fold.
  const sharedLayout = readBotFolderLayout()
  const ownFolds = isSecondaryAppWindow() ? state.collapsedGroups : null
  const layout = ownFolds ? folderLayoutHere(sharedLayout, rawEntries, ownFolds) : sharedLayout
  const shownLayout =
    view.hidePoppedOutBots && canHidePoppedOutNow
      ? withoutFoldersElsewhere(layout, rawEntries, poppedOutKeys)
      : layout
  const grouped =
    layout.folders.length || layout.loose.length
      ? arrangeFolders(arranged, shownLayout, view.sortBy === 'manual')
      : null
  const all = grouped?.all ?? arranged
  const pins = readBotPins()
  const pinned = pins.keys.length ? arrangePins(grouped?.rows ?? arranged, all, pins) : null
  if (isBotsSectionCollapsed(state)) {
    const factById = new Map<string, FallbackPreviewFact>()
    for (const entry of all) {
      if (entry.kind === 'bot') {
        factById.set(entry.id, previewFactFor(entry, infos.get(entry.id)!))
      }
    }
    const facts = all.flatMap((entry) => factById.get(entry.id) ?? [])
    const pinnedFacts = pinned?.reached.flatMap(({ id }) => factById.get(id) ?? []) ?? []
    return rankBotsForPreview(facts, pinnedFacts).map((fact) => ({
      kind: 'bot' as const,
      bot: fact.bot
    }))
  }
  const visible = pinned?.visible ?? grouped?.visible ?? arranged
  return visible.map((entry) =>
    entry.kind === 'bot' ? { kind: 'bot', bot: entry.bot } : { kind: 'group', group: entry.group }
  )
}

/** The bot or group at `index` in the Bots section's current order, or null when there is none. */
export function resolveBotNumberShortcutTarget(index: number): BotNumberTarget | null {
  if (index < 0) {
    return null
  }
  // Secondary windows only show the rows their scoped sidebar publishes; before that they have none.
  const targets = publishedTargets ?? (isMainWindow() ? computeOrderedTargets() : null)
  return targets?.[index] ?? null
}

/** Opens the row at `index`; false when there is no such row or it could not open. */
export async function activateBotNumberShortcut(index: number): Promise<boolean> {
  const target = resolveBotNumberShortcutTarget(index)
  if (!target) {
    return false
  }
  const token = ++activationSeq
  const current = (): boolean => token === activationSeq
  if (target.kind === 'group') {
    return (await openBotGroup(target.group, undefined, current)) !== null
  }
  return openBotHomeTabById({ hostId: target.bot.hostId, id: target.bot.id }, { current })
}
