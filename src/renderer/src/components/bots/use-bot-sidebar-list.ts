import { useCallback, useMemo, useOptimistic } from 'react'
import { usePublishedPendingBots } from './bot-needs-you-published'
import { useShallow } from '@/store/shallow'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotFolders } from './bot-folder-storage'
import { arrangeFolders } from './bot-sidebar-folders'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import {
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  useBotHomeWorkers,
  useBotSidebarArrangement,
  type BotHomeWorkerInput
} from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import {
  isPinnedBotSidebarEntry,
  pinnedBotSidebarEntriesFirst
} from '../../../../shared/bots/bot-sidebar-view'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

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
  const poppedOutEntryKeys = poppedOutBotEntryKeys(savedEntries, ownershipIndex)
  let botCount = 0
  const savedHomeBots: BotHomeWorkerInput[] = []
  for (const entry of savedEntries) {
    const bot = entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
    if (bot) {
      botCount++
    }
    savedHomeBots.push({ home: entry.home, bot })
  }
  const homeWorkers = useBotHomeWorkers(savedHomeBots, botCount)
  const homeWorkersByHostIdentity = new Map(
    savedEntries.map(({ home }, i) => [getFolderWorkspaceHostIdentity(home), homeWorkers[i]!])
  )
  const savedRows = savedEntries.filter((e) => e.kind === 'bot')
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = new Map<string, BotPreviewSignal>()
  const factById = new Map<string, (typeof savedFacts)[number]>()
  const layout = useBotFolders(foldersEnabled)
  const sortBy = useAppStoreKey('botSidebarView', (s) => s.sortBy)
  const manual = sortBy === 'manual'
  const hideSleeping = useAppStoreKey('botSidebarView', (s) => s.hideSleepingBots) && !tabScoped
  const pending = usePublishedPendingBots(hideSleeping)
  const hasFolded = useMemo(() => layout.folders.some((f) => f.folded), [layout.folders])
  const permissions = hasFolded ? new Set<string>() : null
  const asleepIds = new Set<string>()
  for (const fact of savedFacts) {
    const key = botSidebarEntryKey(fact.bot)
    if (sortBy === 'smart') {
      sortSignals.set(key, fact.sortSignal)
    }
    factById.set(key, fact)
    if (permissions && fact.status === 'permission') {
      permissions.add(botRefKey(fact.bot))
    }
    if (!hideSleeping) {
      continue
    }
    // Keep the open bot and any popped-out bot visible.
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const sleeping =
      fact.sortSignal !== 'attention' &&
      botPreviewSignal(fact) === null &&
      !poppedOutEntryKeys.has(key) &&
      (fact.bot.paused || !pending?.has(botRefKey(fact.bot)))
    const workers = homeWorkersByHostIdentity.get(home)?.workers
    const away = botWorkspaceId !== folderWorkspaceKey(fact.home.id)
    if (sleeping && away && !workers?.some((w) => w.id === activeWorkspaceId)) {
      asleepIds.add(key)
    }
  }
  const { entries: sorted, searchEntries } = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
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
    return pinnedBotSidebarEntriesFirst(
      sorted.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
    )
  }, [preview, sorted, sortBy])
  const grouped = useMemo(
    () =>
      layout.folders.length || layout.loose.length
        ? arrangeFolders(arranged, layout, manual, isPinnedBotSidebarEntry)
        : null,
    [arranged, layout, manual]
  )
  const all = grouped?.all ?? arranged
  const entries = grouped?.visible ?? arranged
  const rows = grouped?.rows ?? entries
  // A search ranks its matches in the same folder order, pins aside.
  const ranked = useMemo(
    () => (grouped ? arrangeFolders(searchEntries, layout, manual).all : searchEntries),
    [grouped, searchEntries, layout, manual]
  )
  const facts = all.flatMap((entry) => factById.get(entry.id) ?? [])
  // What a folder may hold back by a filter; a pinned member shows above the folders instead.
  const savedIds = useMemo(
    () =>
      layout.folders.length
        ? new Set(savedEntries.filter((e) => !isPinnedBotSidebarEntry(e)).map((e) => e.id))
        : emptyIds,
    [savedEntries, layout.folders]
  )
  return {
    homeWorkers,
    arranged: all,
    searchEntries: ranked,
    showOrder,
    layout,
    entries,
    rows,
    grouped,
    manual,
    facts,
    permissions: useShallow((keys: ReadonlySet<string>) => keys)(permissions ?? emptyIds),
    savedIds
  }
}
