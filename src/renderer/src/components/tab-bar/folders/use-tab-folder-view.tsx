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
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTabAttentionBadge } from '../terminal-tabs/terminal-tab-activity-status'
import { TAB_COLOR_VALUES } from '../terminal-tabs/TabColorPickerRow'
import type { TabBarItem } from '../model/tab-bar-item-model'
import {
  buildTabFolderBuckets,
  tabFolderColor,
  tabToOpenInBucket,
  withoutTabFolderPrefix
} from './tab-folder-buckets'
import { useTabFoldersEnabled } from './tab-folders-setting'
import type { TabFolderRailBucket } from './TabFolderRail'
import {
  tabFolderRollup,
  tabFolderStatusSource,
  tabFolderTabBadge,
  type TabFolderRollup
} from './tab-folder-status'

type TabFolderView = {
  /** The tabs of the bucket the strip shows, pinned tabs included. */
  items: TabBarItem[]
  sortableIds: string[]
  /** The folder rail's chips; null when the pane has no folders. */
  rail: TabFolderRailBucket[] | null
  /** The tab a chip opens on: the bucket's most recent, or its first. */
  tabToOpen: (bucketKey: string) => TabBarItem | undefined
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

/**
 * The strip narrowed to one folder's tabs, and the rail of folder chips that picks which. Only a
 * strip whose header has a row for the rail (`hasRail`) narrows; any other shows every tab.
 */
export function useTabFolderView({
  worktreeId,
  groupId,
  orderedItems,
  sortableIds,
  hasRail
}: {
  worktreeId: string
  groupId: string
  orderedItems: TabBarItem[]
  sortableIds: string[]
  hasRail: boolean
}): TabFolderView {
  const group = useAppStoreEntry('groupsByWorktree', worktreeId, (groups): TabGroup | undefined =>
    groups?.find((entry) => entry.id === groupId)
  )
  const foldersEnabled = useTabFoldersEnabled()
  const folders = foldersEnabled && hasRail ? group?.folders : undefined
  const activeTabId = group?.activeTabId ?? null
  // The same rows as shownTabFolderBuckets, which closes, digits, drops and new tabs act on.
  const buckets = useMemo(
    () =>
      buildTabFolderBuckets(
        orderedItems.map((item) => item.unifiedTabId),
        new Set(orderedItems.flatMap((item) => (item.isPinned ? [item.unifiedTabId] : []))),
        folders,
        activeTabId
      ),
    [orderedItems, folders, activeTabId]
  )

  const items = useMemo(
    () =>
      buckets?.hidden.size
        ? orderedItems.filter((item) => !buckets.hidden.has(item.unifiedTabId))
        : orderedItems,
    [orderedItems, buckets]
  )
  const shownSortableIds = useMemo(() => {
    if (!buckets?.hidden.size) {
      return sortableIds
    }
    const hiddenIds = new Set(
      orderedItems.flatMap((item) => (buckets.hidden.has(item.unifiedTabId) ? [item.id] : []))
    )
    return sortableIds.filter((id) => !hiddenIds.has(id))
  }, [orderedItems, sortableIds, buckets])

  const itemByUnifiedId = useMemo(
    () => new Map(orderedItems.map((item) => [item.unifiedTabId, item])),
    [orderedItems]
  )
  const statusSources = useMemo(
    () =>
      buckets?.buckets.map((bucket) => {
        const sources = bucket.tabIds.map((tabId) => {
          const item = itemByUnifiedId.get(tabId)
          return item ? tabFolderStatusSource(item) : null
        })
        const present = sources.filter((source) => source !== null)
        return { sources, present, chats: present.flatMap((source) => source.chat ?? []) }
      }) ?? [],
    [buckets, itemByUnifiedId]
  )
  // Pane titles a terminal's agent sets arrive in the live title store before the app store.
  const liveTitlesVersion = useLiveTabTitlesVersion(statusSources.length > 0)
  // A string, so a status change that moves no glyph redraws nothing.
  const statusKey = useAppStoreFieldsWhen(
    statusSources.length > 0,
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
        // The chip shows one status; its list shows each tab's.
        return JSON.stringify(
          statusSources.map((bucket) => ({
            rollup: tabFolderRollup(bucket.present, bucket.chats, s),
            badges: bucket.sources.map((source) => tabFolderTabBadge(source, s))
          }))
        )
      }),
    '[]'
  )
  const rail = useMemo((): TabFolderRailBucket[] | null => {
    if (!buckets) {
      return null
    }
    // Parses the key this hook wrote above.
    const statuses: { rollup: TabFolderRollup; badges: (TerminalTabAttentionBadge | null)[] }[] =
      JSON.parse(statusKey)
    return buckets.buckets.map((bucket, index) => {
      const status = statuses[index]
      return {
        key: bucket.key,
        folder: bucket.folder,
        color: bucket.folder
          ? (bucket.folder.color ?? tabFolderColor(bucket.folder.id, TAB_COLOR_VALUES))
          : null,
        active: bucket.key === buckets.activeKey,
        rollup: status?.rollup ?? null,
        tabs: bucket.tabIds.map((tabId, at) => {
          const item = itemByUnifiedId.get(tabId)
          return {
            id: tabId,
            // Read when the list opens: chat names arrive after the strip draws.
            title: () =>
              item ? withoutTabFolderPrefix(titleOf(item), bucket.folder?.name ?? null) : tabId,
            badge: status?.badges[at] ?? null
          }
        })
      }
    })
  }, [buckets, itemByUnifiedId, statusKey])

  const recentTabIds = group?.recentTabIds
  const tabToOpen = useMemo(
    () =>
      (bucketKey: string): TabBarItem | undefined => {
        const bucket = buckets?.buckets.find((entry) => entry.key === bucketKey)
        const tabId = bucket ? tabToOpenInBucket(bucket, recentTabIds) : undefined
        return tabId ? itemByUnifiedId.get(tabId) : undefined
      },
    [buckets, recentTabIds, itemByUnifiedId]
  )

  return { items, sortableIds: shownSortableIds, rail, tabToOpen }
}
