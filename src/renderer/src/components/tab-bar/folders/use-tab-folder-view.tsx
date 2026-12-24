import { useMemo } from 'react'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import {
  readLiveRuntimePaneTitlesRecord,
  readLiveTabLabel,
  readLiveTerminalTabTitle
} from '@/store/keyed-subscriptions/live-tab-title-store'
import { useLiveTabTitlesVersion } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { recomputeOn } from '@/lib/recompute-on'
import type {
  TabFolder,
  TabGroup
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTabAttentionBadge } from '../terminal-tabs/terminal-tab-activity-status'
import { TAB_COLOR_VALUES } from '../terminal-tabs/TabColorPickerRow'
import type { TabBarItem } from '../model/tab-bar-item-model'
import {
  collapsedFolderTabIds,
  placeTabFolderLabels,
  tabFolderColor,
  withoutTabFolderPrefix
} from './tab-folder-strip'
import { useTabFoldersEnabled } from './tab-folders-setting'
import type { TabFolderLabelModel } from './TabFolderLabel'
import {
  tabFolderRollup,
  tabFolderStatusSource,
  tabFolderTabBadge,
  type TabFolderRollup
} from './tab-folder-status'

export type TabFolderView = {
  /** The strip's tabs, without those a collapsed folder hides. */
  items: TabBarItem[]
  sortableIds: string[]
  /** The folders' labels in strip order; empty when the pane has no folders. */
  labels: TabFolderLabelModel[]
  /** Folder members' colors, by item id. */
  colorByItemId: ReadonlyMap<string, string>
}

function titleOf(item: TabBarItem): string {
  switch (item.type) {
    case 'terminal':
      return item.data.customTitle ?? readLiveTerminalTabTitle(item.id, item.data.title)
    case 'editor':
      return item.data.relativePath.split(/[\\/]/).pop() || item.data.relativePath
    case 'browser':
      return item.data.title || item.data.url
    case 'agent-session':
      // A chat's name lives in its host's naming feed, not on the tab.
      return readStructuredChatTabName(item.data, useAppStore.getState())
    case 'room':
    case 'simulator':
      return item.data.customLabel ?? readLiveTabLabel(item.unifiedTabId, item.data.label)
  }
}

function colorOf(folder: TabFolder): string {
  return folder.color ?? tabFolderColor(folder.id, TAB_COLOR_VALUES)
}

/** The strip's tabs with collapsed folders folded away, and the label each folder shows. */
export function useTabFolderView({
  worktreeId,
  groupId,
  orderedItems,
  sortableIds,
  pinnedHomeId
}: {
  worktreeId: string
  groupId: string
  orderedItems: TabBarItem[]
  sortableIds: string[]
  /** A bot's Home, in its own slot before the strip: no folder draws or hides it. */
  pinnedHomeId: string | null
}): TabFolderView {
  const group = useAppStoreEntry('groupsByWorktree', worktreeId, (groups): TabGroup | undefined =>
    groups?.find((entry) => entry.id === groupId)
  )
  const foldersEnabled = useTabFoldersEnabled()
  const storedFolders = foldersEnabled ? group?.folders : undefined
  const homeTabId =
    storedFolders && pinnedHomeId !== null
      ? orderedItems.find((item) => item.id === pinnedHomeId)?.unifiedTabId
      : undefined
  const folders = useMemo(
    () =>
      homeTabId === undefined
        ? storedFolders
        : storedFolders?.flatMap((folder) => {
            const tabIds = folder.tabIds.filter((tabId) => tabId !== homeTabId)
            return tabIds.length > 0 ? [{ ...folder, tabIds }] : []
          }),
    [storedFolders, homeTabId]
  )
  const activeTabId = group?.activeTabId ?? null
  // The same tabs as hiddenTabFolderTabs, which closes, digits and cycling skip.
  const hidden = useMemo(() => collapsedFolderTabIds(folders, activeTabId), [folders, activeTabId])
  const items = useMemo(
    () =>
      hidden.size ? orderedItems.filter((item) => !hidden.has(item.unifiedTabId)) : orderedItems,
    [orderedItems, hidden]
  )
  const shownSortableIds = useMemo(() => {
    if (!hidden.size) {
      return sortableIds
    }
    const hiddenIds = new Set(
      orderedItems.flatMap((item) => (hidden.has(item.unifiedTabId) ? [item.id] : []))
    )
    return sortableIds.filter((id) => !hiddenIds.has(id))
  }, [orderedItems, sortableIds, hidden])

  const itemByUnifiedId = useMemo(
    () => new Map(orderedItems.map((item) => [item.unifiedTabId, item])),
    [orderedItems]
  )
  const placed = useMemo(
    () =>
      folders?.length
        ? placeTabFolderLabels(
            orderedItems.map((item) => item.unifiedTabId),
            folders,
            hidden
          )
        : [],
    [orderedItems, folders, hidden]
  )
  // Only a collapsed folder's label shows its tabs' states.
  const statusSources = useMemo(
    () =>
      placed.flatMap(({ folder }) => {
        if (!folder.collapsed) {
          return []
        }
        const sources = folder.tabIds.map((tabId) => {
          const item = itemByUnifiedId.get(tabId)
          return item ? tabFolderStatusSource(item) : null
        })
        const present = sources.filter((source) => source !== null)
        return [
          {
            folderId: folder.id,
            sources,
            present,
            chats: present.flatMap((source) => source.chat ?? [])
          }
        ]
      }),
    [placed, itemByUnifiedId]
  )
  // Pane titles a terminal's agent sets arrive in the live title store before the app store.
  const readsStatus = statusSources.some((source) => source.present.length > 0)
  const readsTitles = statusSources.some((source) =>
    source.present.some((tab) => tab.chat === null && tab.roomId === undefined)
  )
  const liveTitlesVersion = useLiveTabTitlesVersion(readsTitles)
  // A string, so a status change that moves no glyph redraws nothing.
  const statusKey = useAppStoreFieldsWhen(
    readsStatus,
    [
      'agentStatusByPaneKey',
      'agentStatusEpoch',
      'ptyIdsByTabId',
      'runtimePaneTitlesByTabId',
      'terminalLayoutsByTabId',
      'paneForegroundAgentByPaneKey',
      'unreadTerminalTabs',
      'unreadAgentCompletionPanes',
      'structuredChatSleptAtByPaneKey'
    ],
    (stored) =>
      recomputeOn([liveTitlesVersion], () => {
        const s = {
          ...stored,
          runtimePaneTitlesByTabId: readLiveRuntimePaneTitlesRecord(stored.runtimePaneTitlesByTabId)
        }
        // The label shows one status; its list shows each tab's.
        return JSON.stringify(
          statusSources.map((bucket) => ({
            rollup: tabFolderRollup(bucket.present, bucket.chats, s),
            badges: bucket.sources.map((source) => tabFolderTabBadge(source, s))
          }))
        )
      }),
    '[]'
  )
  const labels = useMemo((): TabFolderLabelModel[] => {
    // Parses the key this hook wrote above.
    const statuses: { rollup: TabFolderRollup; badges: (TerminalTabAttentionBadge | null)[] }[] =
      JSON.parse(statusKey)
    const statusOf = new Map(
      statusSources.map((source, index) => [source.folderId, statuses[index]])
    )
    return placed.map(({ folder, beforeId }) => {
      const status = statusOf.get(folder.id)
      return {
        folder,
        color: colorOf(folder),
        beforeItemId: beforeId === null ? null : (itemByUnifiedId.get(beforeId)?.id ?? null),
        rollup: status?.rollup ?? null,
        tabs: folder.tabIds.map((tabId, at) => {
          const item = itemByUnifiedId.get(tabId)
          return {
            id: tabId,
            // Read when the list opens: chat names arrive after the strip draws.
            title: () => (item ? withoutTabFolderPrefix(titleOf(item), folder.name) : tabId),
            badge: status?.badges[at] ?? null
          }
        })
      }
    })
  }, [placed, itemByUnifiedId, statusKey, statusSources])
  const colorByItemId = useMemo(
    () =>
      new Map(
        (folders ?? []).flatMap((folder) =>
          folder.tabIds.flatMap((tabId) => {
            const item = itemByUnifiedId.get(tabId)
            return item ? [[item.id, colorOf(folder)] as const] : []
          })
        )
      ),
    [folders, itemByUnifiedId]
  )

  return { items, sortableIds: shownSortableIds, labels, colorByItemId }
}
