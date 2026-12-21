import { useMemo } from 'react'
import { usePublishedPendingBots } from './bot-needs-you-published'
import { useShallow } from '@/store/shallow'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotFolders } from './bot-folder-storage'
import { arrangeFolders } from './bot-sidebar-folders'
import { arrangeMachineRows } from './bot-sidebar-machines'
import { useBotHostMachines } from './use-bot-host-machines'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useBotMachineGroups } from '@/lib/bot-machine-groups-client'
import { useTranslate } from '@/i18n/use-translate'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import {
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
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
  const savedHomeBots = savedEntries.map((entry) => ({
    home: entry.home,
    bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
  }))
  const homeWorkers = useBotHomeWorkers(savedHomeBots)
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
  const arranged = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  const grouped = useMemo(
    () =>
      layout.folders.length || (manual && layout.loose.length)
        ? arrangeFolders(arranged, layout, manual)
        : null,
    [arranged, layout, manual]
  )
  const all = grouped?.all ?? arranged
  const t = useTranslate()
  const machineView = useBotMachineGroups()
  const hostKey = [
    ...new Set(savedEntries.map((e) => (e.kind === 'bot' ? e.bot.hostId : e.group.hostId)))
  ].join('\n')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parts are the entries' own host ids, joined above.
  const hostIds = useMemo(
    () => (hostKey ? hostKey.split('\n') : []) as ExecutionHostId[],
    [hostKey]
  )
  const hostMachines = useBotHostMachines(hostIds, machineView.machines)
  // A string, so the sections rebuild when a bot starts or stops, not on every render.
  const runningKeys = all
    .filter((entry) => {
      const status = factById.get(entry.id)?.status
      return status === 'working' || status === 'monitoring'
    })
    .map((entry) => entry.id)
    .join('\n')
  // A bot's own window lists that bot alone, so it has nothing to tell apart.
  const machines = useMemo(() => {
    if (!foldersEnabled) {
      return null
    }
    const running = new Set(runningKeys ? runningKeys.split('\n') : [])
    return arrangeMachineRows(grouped?.rows ?? arranged, machineView.groups, {
      bareId: (entry) => (entry.kind === 'bot' ? entry.bot.id : entry.group.id),
      machineOf: (entry) =>
        hostMachines.get(entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId),
      running: (entry) => running.has(entry.id),
      otherTitle: t('bots.machines.other', 'Other')
    })
  }, [foldersEnabled, grouped, arranged, machineView.groups, hostMachines, runningKeys, t])
  const entries = machines?.visible ?? grouped?.visible ?? arranged
  const rows = machines?.rows ?? grouped?.rows ?? entries
  const facts = all.flatMap((entry) => factById.get(entry.id) ?? [])
  const savedIds = useMemo(
    () => (layout.folders.length ? new Set(savedEntries.map((e) => e.id)) : emptyIds),
    [savedEntries, layout.folders]
  )
  return {
    homeWorkers,
    arranged: all,
    layout,
    entries,
    rows,
    grouped,
    machines,
    manual,
    facts,
    permissions: useShallow((keys: ReadonlySet<string>) => keys)(permissions ?? emptyIds),
    savedIds
  }
}
