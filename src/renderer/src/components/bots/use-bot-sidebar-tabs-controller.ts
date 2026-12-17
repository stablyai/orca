import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotPreviewFacts } from '../../../../shared/bots/bot-collapsed-preview'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import {
  BOT_SIDEBAR_TAB_MAX_COUNT,
  deleteBotSidebarTab,
  filterEntriesByBotSidebarTab,
  findActiveBotSidebarTab,
  reorderBotSidebarTab,
  restoreBotSidebarTab,
  selectBotSidebarTab,
  updateBotSidebarTab,
  type BotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'
import type { BotSidebarTabDialogTarget } from './BotSidebarTabDialog'
import { useBotSidebarTabDrop } from './use-bot-sidebar-tab-drop'
import { useBotSidebarTabSignals } from './use-bot-sidebar-tab-signals'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

/** Owns the Bots sidebar's filter tab view, dialog target, CRUD toast/undo, signals and row drops. */
export function useBotSidebarTabsController({
  savedEntries,
  arrangedEntries,
  botFacts,
  homeWorkersByHostIdentity,
  manualDraggingId,
  tabDropCommitRef,
  searchOpen
}: {
  savedEntries: readonly Entry[]
  arrangedEntries: readonly Entry[]
  botFacts: readonly (BotPreviewFacts & { bot: Bot })[]
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
  manualDraggingId: string | null
  tabDropCommitRef: RefObject<((event: PointerEvent, entryId: string) => boolean) | null>
  searchOpen: boolean
}) {
  const botSidebarTabs = useAppStoreKey('botSidebarTabs')
  const setBotSidebarTabs = appStoreActions.setBotSidebarTabs
  const tabIdPrefix = useId()
  const tabPanelId = `${tabIdPrefix}-panel`
  const [tabDialog, setTabDialog] = useState<BotSidebarTabDialogTarget | null>(null)
  const [manageTabsOpen, setManageTabsOpen] = useState(false)
  // Monotonic counter incremented on explicit tab selection so delete Undo never overrides a later choice of All.
  const selectionVersionRef = useRef(0)
  useEffect(() => {
    if (botSidebarTabs.activeTabId !== null) {
      selectionVersionRef.current += 1
    }
  }, [botSidebarTabs.activeTabId])

  const activeTab = useMemo(() => findActiveBotSidebarTab(botSidebarTabs), [botSidebarTabs])
  const visibleEntries = useMemo(
    () => filterEntriesByBotSidebarTab(arrangedEntries, botSidebarTabs),
    [arrangedEntries, botSidebarTabs]
  )
  const savedTabEntries = useMemo(
    () => filterEntriesByBotSidebarTab(savedEntries, botSidebarTabs),
    [savedEntries, botSidebarTabs]
  )
  const metaByTabId = useBotSidebarTabSignals({
    tabs: botSidebarTabs.tabs,
    arrangedEntries,
    botFacts,
    homeWorkersByHostIdentity
  })

  const resolveEntryName = useCallback(
    (entryId: string) => {
      const entry = savedEntries.find((candidate) => candidate.id === entryId)
      if (!entry) {
        return null
      }
      return entry.kind === 'bot' ? entry.bot.name : entry.group.name
    },
    [savedEntries]
  )

  const tabDrop = useBotSidebarTabDrop({
    manualDraggingId,
    hasCustomTabs: botSidebarTabs.tabs.length > 0,
    enabled: !searchOpen,
    tabDropCommitRef,
    resolveEntryName
  })

  const selectTab = useCallback(
    (tabId: string | null) => {
      selectionVersionRef.current += 1
      setBotSidebarTabs((current) => selectBotSidebarTab(current, tabId))
    },
    [setBotSidebarTabs]
  )

  const renameTab = useCallback(
    (tabId: string, name: string) => {
      setBotSidebarTabs((current) => updateBotSidebarTab(current, tabId, { name }))
    },
    [setBotSidebarTabs]
  )

  const reorderTab = useCallback(
    (tabId: string, toIndex: number) => {
      setBotSidebarTabs((current) => reorderBotSidebarTab(current, tabId, toIndex))
    },
    [setBotSidebarTabs]
  )

  const deleteTab = useCallback(
    (tab: BotSidebarTab) => {
      const beforeDelete = useAppStore.getState().botSidebarTabs
      const deletedIndex = beforeDelete.tabs.findIndex((candidate) => candidate.id === tab.id)
      if (deletedIndex === -1) {
        return
      }
      const deletedTab = beforeDelete.tabs[deletedIndex]!
      const wasActive = beforeDelete.activeTabId === deletedTab.id
      const selectionVersionAtDelete = selectionVersionRef.current
      setBotSidebarTabs((current) => deleteBotSidebarTab(current, deletedTab.id))
      toast.info(
        translate('bots.tabs.deleted', 'Deleted tab “{{name}}”.', { name: deletedTab.name }),
        {
          action: {
            label: translate('bots.tabs.undo', 'Undo'),
            onClick: () => {
              let restored = false
              const canRestoreActive =
                wasActive && selectionVersionRef.current === selectionVersionAtDelete
              appStoreActions.setBotSidebarTabs((current) => {
                const next = restoreBotSidebarTab(current, deletedTab, deletedIndex, {
                  restoreActiveIfUnset: canRestoreActive
                })
                if (next !== current) {
                  restored = true
                }
                return next
              })
              if (!restored) {
                const latest = useAppStore.getState().botSidebarTabs
                if (
                  latest.tabs.length >= BOT_SIDEBAR_TAB_MAX_COUNT &&
                  !latest.tabs.some((candidate) => candidate.id === deletedTab.id)
                ) {
                  toast.error(
                    translate(
                      'bots.tabs.restoreLimitReached',
                      'Cannot restore tab: limit of {{max}} tabs reached.',
                      { max: BOT_SIDEBAR_TAB_MAX_COUNT }
                    )
                  )
                }
              }
            }
          }
        }
      )
    },
    [setBotSidebarTabs]
  )

  const tabActions = useMemo(
    () => ({
      openNewTabForEntry: (entryKey: string) =>
        setTabDialog({ mode: 'create', initialEntryKeys: [entryKey] })
    }),
    []
  )

  const activeTabElementId =
    botSidebarTabs.activeTabId === null
      ? `${tabIdPrefix}-all`
      : `${tabIdPrefix}-${botSidebarTabs.activeTabId}`

  return {
    tabIdPrefix,
    tabPanelId,
    activeTabElementId,
    tabs: botSidebarTabs.tabs,
    activeTabId: botSidebarTabs.activeTabId,
    activeTab,
    canCreateTab: botSidebarTabs.tabs.length < BOT_SIDEBAR_TAB_MAX_COUNT,
    visibleEntries,
    savedTabEntries,
    metaByTabId,
    tabDialog,
    setTabDialog,
    manageTabsOpen,
    setManageTabsOpen,
    tabActions,
    tabDrop,
    selectTab,
    renameTab,
    reorderTab,
    deleteTab
  }
}
