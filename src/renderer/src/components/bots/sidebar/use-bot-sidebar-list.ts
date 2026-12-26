import { useCallback, useMemo, useOptimistic } from 'react'
import { usePublishedPendingBots } from '../needs-you/bot-needs-you-published'
import { useShallow } from '@/store/shallow'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotSidebarSelectionEntry } from './ordering/use-bot-sidebar-selection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotFolders } from '../folders/bot-folder-storage'
import {
  canHidePoppedOut,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { folderLayoutHere, withoutFoldersElsewhere } from '../folders/bot-folder-partial-view'
import type { BotAskPanes } from '../folders/bot-folder-attention'
import { arrangeFolders } from '../folders/bot-sidebar-folders'
import { askSet } from '@/lib/bot-catalog-attention'
import { arrangePins, canPin, useBotPins, visibleTopCount } from './ordering/bot-pins'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from '../hosts/bot-sidebar-entry-keys'
import {
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../../shared/bots/sidebar/bot-collapsed-preview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getFolderWorkspaceHostIdentity } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  useBotHomeWorkers,
  useBotSidebarArrangement,
  type BotHomeWorkerInput
} from './ordering/use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './rows/BotCollapsedPreview'
import { useFolderFilter } from '../use-folder-filter'
import { useFolderRunning } from '../folders/bot-folder-attention'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

const emptyIds: ReadonlySet<string> = new Set()
export function useBotSidebarList(
  savedEntries: BotSidebarSelectionEntry[],
  botWorkspaceId: string | null,
  activeWorkspaceId: string | null,
  tabScoped: boolean,
  foldersEnabled: boolean
) {
  // Compute home & worker statuses once and share across sorting and folded preview.
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = useMemo(
    () => poppedOutBotEntryKeys(savedEntries, ownershipIndex),
    [savedEntries, ownershipIndex]
  )
  const savedHomeBots = useMemo<BotHomeWorkerInput[]>(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' ? entry.bot : null
      })),
    [savedEntries]
  )
  const homeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = new Map(
    savedEntries.map(({ home }, i) => [getFolderWorkspaceHostIdentity(home), homeWorkers[i]!])
  )
  const savedRows = savedEntries.filter((e) => e.kind === 'bot')
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = new Map<string, BotPreviewSignal>()
  const factById = new Map<string, (typeof savedFacts)[number]>()
  const sharedLayout = useBotFolders(foldersEnabled)
  const ownFolds = useAppStoreKey('collapsedGroups', (s) => (isSecondaryAppWindow() ? s : null))
  const layout = useMemo(
    () => (ownFolds ? folderLayoutHere(sharedLayout, savedEntries, ownFolds) : sharedLayout),
    [ownFolds, sharedLayout, savedEntries]
  )
  const hidesPoppedOut =
    useAppStoreKey('botSidebarView', (s) => s.hidePoppedOutBots) && canHidePoppedOut()
  const shownLayout = useMemo(
    () =>
      hidesPoppedOut ? withoutFoldersElsewhere(layout, savedEntries, poppedOutEntryKeys) : layout,
    [hidesPoppedOut, layout, savedEntries, poppedOutEntryKeys]
  )
  const sortBy = useAppStoreKey('botSidebarView', (s) => s.sortBy)
  const manual = sortBy === 'manual'
  const hideSleeping = useAppStoreKey('botSidebarView', (s) => s.hideSleepingBots) && !tabScoped
  const pending = usePublishedPendingBots(hideSleeping)
  const pins = useBotPins(foldersEnabled)
  const pinKeys = askSet(pins.keys)
  const permissions = new Map<string, readonly (string | null)[]>()
  const asleepIds = new Set<string>()
  for (const fact of savedFacts) {
    const key = botSidebarEntryKey(fact.bot)
    if (sortBy === 'smart') {
      sortSignals.set(key, fact.sortSignal)
    }
    factById.set(key, fact)
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const asks = homeWorkersByHostIdentity.get(home)?.asks
    if (asks?.length) {
      permissions.set(botRefKey(fact.bot), asks)
    }
    if (!hideSleeping) {
      continue
    }
    // Keep the open bot, any pinned one and any popped-out bot visible.
    const sleeping =
      fact.sortSignal !== 'attention' &&
      botPreviewSignal(fact) === null &&
      !poppedOutEntryKeys.has(key) &&
      !pinKeys.has(key) &&
      (fact.bot.paused || !pending?.has(botRefKey(fact.bot)))
    const workers = homeWorkersByHostIdentity.get(home)?.workers
    const away = botWorkspaceId !== folderWorkspaceKey(fact.home.id)
    if (sleeping && away && !workers?.some((w) => w.id === activeWorkspaceId)) {
      asleepIds.add(key)
    }
  }
  const sorted = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped, pinned: pinKeys }
  )
  const [preview, setPreview] = useOptimistic<{
    ids: readonly string[]
    sortBy: typeof sortBy
  } | null>(null)
  const showOrder = useCallback(
    (ids: readonly string[]) => setPreview({ ids, sortBy }),
    [setPreview, sortBy]
  )
  const arranged = useMemo(() => {
    if (!preview || preview.sortBy !== sortBy) {
      return sorted
    }
    const rank = new Map(preview.ids.map((id, index) => [id, index]))
    return sorted.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
  }, [preview, sorted, sortBy])
  const grouped = useMemo(
    () =>
      layout.folders.length || layout.loose.length
        ? arrangeFolders(arranged, shownLayout, manual)
        : null,
    [arranged, layout, shownLayout, manual]
  )
  const all = grouped?.all ?? arranged
  const pinned = useMemo(
    () => (pins.keys.length ? arrangePins(grouped?.rows ?? arranged, all, pins) : null),
    [pins, grouped, arranged, all]
  )
  const entries = pinned?.visible ?? grouped?.visible ?? arranged
  const rows = pinned?.rows ?? grouped?.rows ?? entries
  const facts = all.flatMap((entry) => factById.get(entry.id) ?? [])
  // A folder's view filter narrows its row's members and hides loose rows that do not match. The
  // permissions set is the folder question badge's own input, so G's needs-you keep rule (S-DOT-7)
  // judges the same badges it renders.
  const {
    visibleRows,
    visibleBots,
    folderProps,
    filterBar,
    collapseAllFolders,
    expandAllFolders,
    clearFilter
  } = useFolderFilter(rows, grouped, permissions, foldersEnabled, pinned?.own)
  // The header's "N working" counts bots with a working session, the dot badge's own source.
  const botMembers = useMemo(() => all.filter((entry) => entry.kind === 'bot'), [all])
  const workingBots = useFolderRunning(botMembers).runningBots
  const savedIds = useMemo(
    () => (layout.folders.length ? new Set(savedEntries.map((e) => e.id)) : emptyIds),
    [savedEntries, layout.folders]
  )
  return {
    homeWorkers,
    arranged: all,
    showOrder,
    layout: shownLayout,
    sharedLayout,
    entries,
    rows,
    visibleRows,
    visibleBots,
    folderProps,
    filterBar,
    collapseAllFolders,
    expandAllFolders,
    clearFilter,
    workingBots,
    grouped,
    pinned,
    shown: rows.length > 0 || pinned !== null,
    topCount: visibleTopCount(visibleRows, pinned?.topIds),
    /** The folder a row is drawn in; a separate pin is drawn in none. */
    folderOf: (id: string) => (pinned?.own.has(id) ? undefined : grouped?.byKey.get(id)),
    canPin: foldersEnabled && canPin(),
    manual,
    facts,
    permissions: useShallow((asks: BotAskPanes) => asks)(permissions),
    savedIds
  }
}
