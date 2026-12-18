import { useMemo } from 'react'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import {
  botSidebarEntryKey,
  getHostKeyedBotSidebarEntries,
  poppedOutBotEntryKeys
} from './bot-sidebar-entry-keys'
import { useBotWindowScopedLists } from './bot-window-scope'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'

export function useBotSidebarModel(
  windowScoped: boolean,
  tabScoped: boolean,
  scopedClaims?: readonly BotWindowClaim[]
) {
  const activeRoomId = useAppStoreFields(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (s) => {
      const tab = selectFrontTab(s)
      return tab?.contentType === 'room' ? tab.entityId : null
    }
  )
  const cycleOrigin = useAppStoreFields(
    ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'],
    selectSidebarCycleOrigin
  )
  const activeWorkspaceId = activeRoomId === null ? cycleOrigin : null
  const botWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const scoped = useBotWindowScopedLists(windowScoped, scopedClaims)
  const { bots, groups } = scoped
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = useMemo(
    () => poppedOutBotEntryKeys(savedEntries, ownershipIndex),
    [savedEntries, ownershipIndex]
  )
  const savedHomeBots = useMemo(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
      })),
    [savedEntries, poppedOutEntryKeys]
  )
  const savedHomeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = useMemo(
    () =>
      new Map(
        savedEntries.map((entry, index) => [
          getFolderWorkspaceHostIdentity(entry.home),
          savedHomeWorkers[index]!
        ])
      ),
    [savedEntries, savedHomeWorkers]
  )
  const savedRows = useMemo(
    () => savedEntries.flatMap((entry) => (entry.kind === 'bot' ? [entry] : [])),
    [savedEntries]
  )
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact.sortSignal])),
    [savedFacts]
  )
  // Hide sleeping bots keeps the open bot and any popped-out bot (it is open in another window, §4.1).
  const asleepIds = useMemo(
    () =>
      new Set(
        savedFacts
          .filter(
            (fact) =>
              botPreviewSignal(fact) === null &&
              !poppedOutEntryKeys.has(botSidebarEntryKey(fact.bot)) &&
              botWorkspaceId !== folderWorkspaceKey(fact.home.id) &&
              !homeWorkersByHostIdentity
                .get(getFolderWorkspaceHostIdentity(fact.home))
                ?.workers.some((worker) => worker.id === activeWorkspaceId)
          )
          .map((fact) => botSidebarEntryKey(fact.bot))
      ),
    [savedFacts, poppedOutEntryKeys, activeWorkspaceId, botWorkspaceId, homeWorkersByHostIdentity]
  )
  const entries = useBotSidebarArrangement(
    savedEntries,
    savedHomeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  return {
    ...scoped,
    activeRoomId,
    botWorkspaceId,
    savedEntries,
    homeWorkers: savedHomeWorkers,
    savedFacts,
    entries
  }
}
