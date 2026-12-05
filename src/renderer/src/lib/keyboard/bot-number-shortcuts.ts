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
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  isSharedBotHost,
  readSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { filterBotSidebarEntriesByHost } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import {
  arrangeBotSidebarEntries,
  withoutPoppedOutBots,
  withoutSharedBots,
  type BotSidebarEntryActivity
} from '#shared/bots/sidebar/bot-sidebar-view'
import { botPreviewFacts, botPreviewSignal } from '#shared/bots/sidebar/bot-collapsed-preview'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import { selectWorkspaceLastActivityAt } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotSidebarEntry } from '#shared/bots/sidebar/bot-sidebar-entries'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'

type BotNumberTarget = { kind: 'bot'; bot: Bot } | { kind: 'group'; group: BotGroup }
type SidebarEntry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

// The sidebar publishes the rows it draws, so digits address exactly what it shows; null means it isn't mounted.
let publishedTargets: readonly BotNumberTarget[] | null = null
// Each new selection owns the open it starts, so a slow older one can't replace what the owner picked next.
let activationSeq = 0

export function setVisibleBotShortcutTargets(targets: readonly BotNumberTarget[] | null): void {
  publishedTargets = targets
}

/** Mirrors the sidebar's activity facts and sleeping test without React hooks. */
function botActivity(
  state: ReturnType<typeof useAppStore.getState>,
  entry: SidebarEntry,
  context: {
    activeWorkspaceId: string | null
    pinKeys: ReadonlySet<string>
    poppedOutKeys: ReadonlySet<string>
  }
): BotSidebarEntryActivity {
  const home = entry.home
  const homeKey = folderWorkspaceKey(home.id)
  const activityAt = Math.max(
    home.lastActivityAt,
    selectWorkspaceLastActivityAt(
      state.folderActivityStamps,
      home,
      getFolderWorkspaceHostIdentity(home)
    ),
    entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0
  )
  if (entry.kind === 'group') {
    const facts = botPreviewFacts({
      own: 'inactive',
      workspaces: [],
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
  const own = selectWorktreeActivityStatus(state, homeKey)
  const facts = botPreviewFacts({
    own,
    workspaces: [],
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
    botPreviewSignal(facts) === null &&
    !context.poppedOutKeys.has(entry.id) &&
    !context.pinKeys.has(entry.id) &&
    (bot.paused || !pending)
  const away = context.activeWorkspaceId !== homeKey
  return { signal, activityAt, asleep: sleeping && away }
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
  const context = {
    activeWorkspaceId: selectSidebarCycleOrigin(state),
    pinKeys,
    poppedOutKeys
  }
  const arranged = arrangeBotSidebarEntries(entries, view, (entry) =>
    botActivity(state, entry, context)
  )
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
  const targets = publishedTargets ?? computeOrderedTargets()
  return targets[index] ?? null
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
