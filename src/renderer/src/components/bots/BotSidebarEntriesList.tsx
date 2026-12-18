import React from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { WorktreeSidebarDropIndicator } from '@/components/sidebar/worktree-list/drag/WorktreeSidebarDropIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botSidebarHostShown } from '../../../../shared/bots/bot-sidebar-host-filter'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  botGroupMemberBots,
  type BotSidebarEntry as BotSidebarListEntry
} from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import type { BotSidebarRowSelection } from './BotSidebarRow'
import { BotSidebarTabEmptyState, type BotSidebarTabEmptyReason } from './BotSidebarTabEmptyState'
import { BotSidebarVirtualRows } from './BotSidebarVirtualRows'
import { BotWindowUnresolvedBotRow } from './BotWindowOfflineRows'
import type { BotWindowEntryWorkersHandler } from './bot-window-scope'
import { SidebarBotsEmptyState } from './SidebarBotsEmptyState'
import { SharedBotRequestRows } from './sharing/SharedBotRequestRows'
import type { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import type { BotSidebarSearchState } from './use-bot-sidebar-search'
import type { useBotSidebarTabsController } from './use-bot-sidebar-tabs-controller'

const BotEntry = lazyWithPreload(
  () => import('./BotSidebarEntry').then((module) => ({ default: module.BotSidebarEntry })),
  { reloadKey: 'bot-sidebar-entry' }
)

export type BotSidebarEntryComponent = React.ComponentType<React.ComponentProps<typeof BotEntry>>

type Entry = BotSidebarListEntry<Bot, BotGroup, FolderWorkspace>

/** Scrollable Bots list body: shared requests, empty/filter states, virtual rows and drop indicator. */
export function BotSidebarEntriesList({
  listRef,
  EagerEntry,
  recoveryEnabled,
  focusRequest,
  windowScoped,
  tabScoped,
  collapsed,
  showTabs,
  hasRequests,
  knownNoBot,
  asleepIds,
  poppedOutEntryKeys,
  savedEntriesCount,
  arrangedEntriesCount,
  entries,
  bots,
  allBots,
  unresolvedClaims,
  draggable,
  windowDrag,
  searchOpen,
  drag,
  tabsController,
  pendingRenameKey,
  revealId,
  previewEntryKey,
  activeGroupId,
  singleBotExpanded,
  selectionForEntry,
  isActiveHome,
  onOpenBot,
  onOpenNewBot,
  onManageGroupMembers,
  onDeleteGroup,
  onClearPendingRename,
  onShortcutWorkersChange
}: {
  listRef: React.RefObject<HTMLDivElement | null>
  EagerEntry?: BotSidebarEntryComponent
  recoveryEnabled: boolean
  focusRequest: BotSidebarSearchState['focusRequest']
  windowScoped: boolean
  tabScoped: boolean
  collapsed: boolean
  showTabs: boolean
  hasRequests: boolean
  knownNoBot: boolean
  asleepIds: ReadonlySet<string>
  poppedOutEntryKeys: ReadonlySet<string>
  savedEntriesCount: number
  arrangedEntriesCount: number
  entries: readonly Entry[]
  bots: readonly Bot[]
  allBots: readonly Bot[]
  unresolvedClaims: readonly { claim: BotWindowClaim; bot: Bot | null }[]
  draggable: boolean
  windowDrag: boolean
  searchOpen: boolean
  drag: ReturnType<typeof useBotSidebarReorder>
  tabsController: ReturnType<typeof useBotSidebarTabsController>
  pendingRenameKey: string | null
  revealId: string | undefined
  previewEntryKey: string | undefined
  activeGroupId: string | null | undefined
  singleBotExpanded: boolean
  selectionForEntry: (entry: Entry) => BotSidebarRowSelection | undefined
  isActiveHome: (bot: Bot, homeId: string) => boolean
  onOpenBot: () => void
  onOpenNewBot: () => void
  onManageGroupMembers: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => void
  onClearPendingRename: (entryId: string) => void
  onShortcutWorkersChange: BotWindowEntryWorkersHandler | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const botSidebarView = useAppStoreKey('botSidebarView')
  const botsVisibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const { draggingGroupId, dropIndicatorY } = drag.state
  const { tabOnlyDraggingId, dropTargetTabId, onTabOnlyPointerDown } = tabsController.tabDrop
  const { activeTab, tabPanelId, activeTabElementId } = tabsController
  const hasCustomTabs = tabsController.tabs.length > 0
  const tabsPanelWired = showTabs && hasCustomTabs
  const emptyTabReason: BotSidebarTabEmptyReason = (() => {
    const savedMembers = tabsController.savedTabEntries
    if (!showTabs || activeTab === null || entries.length > 0 || savedMembers.length === 0) {
      return 'empty'
    }
    const baseVisible = (entry: Entry): boolean => {
      const hostId = entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId
      if (!botSidebarHostShown(hostId, botsVisibleHostIds, isSharedBotHost)) {
        return false
      }
      if (entry.kind === 'bot' && botSidebarView.hideSharedBots && isSharedBotHost(hostId)) {
        return false
      }
      if (botSidebarView.hidePoppedOutBots && poppedOutEntryKeys.has(entry.id)) {
        return false
      }
      return true
    }
    if (
      botSidebarView.hidePausedBots &&
      savedMembers.some(
        (entry) =>
          entry.kind === 'bot' &&
          entry.bot.paused &&
          baseVisible(entry) &&
          (!botSidebarView.hideSleepingBots || !asleepIds.has(entry.id))
      )
    ) {
      return 'paused'
    }
    if (
      botSidebarView.hideSleepingBots &&
      savedMembers.some(
        (entry) =>
          entry.kind === 'bot' &&
          asleepIds.has(entry.id) &&
          baseVisible(entry) &&
          (!botSidebarView.hidePausedBots || !entry.bot.paused)
      )
    ) {
      return 'sleeping'
    }
    return 'filtered'
  })()
  return (
    <div
      ref={listRef}
      id={tabsPanelWired ? tabPanelId : undefined}
      role={tabsPanelWired ? 'tabpanel' : undefined}
      aria-labelledby={tabsPanelWired ? activeTabElementId : undefined}
      data-bot-sidebar-list=""
      data-bot-window-chat-list={windowScoped ? '' : undefined}
      className={cn(
        'bot-sidebar-scrollbar relative flex min-h-0 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]',
        windowScoped && 'flex-1',
        (entries.length > 0 || hasRequests || unresolvedClaims.length > 0) && 'pb-1 px-1',
        collapsed && 'hidden'
      )}
    >
      {/* Shares offered to this account sit first, where each agent will join the list. */}
      {collapsed || windowScoped ? null : <SharedBotRequestRows />}
      {/* A room kept after its last bot went still lists, so it can be opened or deleted. */}
      {collapsed ? null : savedEntriesCount > 0 && arrangedEntriesCount === 0 ? (
        <div className="px-4 text-xs text-muted-foreground">
          {t('bots.options.noneMatch', 'No bots match these filters.')}
        </div>
      ) : savedEntriesCount === 0 && unresolvedClaims.length === 0 ? (
        hasRequests || windowScoped || !knownNoBot ? null : (
          <SidebarBotsEmptyState onNewBot={onOpenNewBot} />
        )
      ) : showTabs && activeTab !== null && entries.length === 0 ? (
        <BotSidebarTabEmptyState
          reason={emptyTabReason}
          onEditTab={() => tabsController.setTabDialog({ mode: 'edit', tab: activeTab })}
          onShowAll={() => tabsController.selectTab(null)}
          onShowPaused={() => appStoreActions.setBotSidebarView({ hidePausedBots: false })}
          onShowSleeping={() => appStoreActions.setBotSidebarView({ hideSleepingBots: false })}
          onResetFilters={() => {
            appStoreActions.setBotSidebarView({
              hidePausedBots: false,
              hideSleepingBots: false,
              hideSharedBots: false,
              hidePoppedOutBots: false
            })
            appStoreActions.setBotsVisibleHostIds(null)
          }}
        />
      ) : (
        <>
          {entries.length > 0 ? (
            <BotSidebarVirtualRows
              getPendingEntry={recoveryEnabled ? BotEntry.WithFallback.getPending : undefined}
              entries={entries}
              draggingId={draggingGroupId ?? tabOnlyDraggingId}
              revealId={revealId}
              previewId={previewEntryKey}
              renderEntry={(entry, index, fallback, previewRef) => {
                const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
                const entryDrag: BotSidebarEntryDrag | undefined =
                  draggable || (windowDrag && entry.kind === 'bot')
                    ? {
                        index,
                        dragging: draggingGroupId === entry.id,
                        settling: draggingGroupId !== null,
                        offset: drag.offsets?.get(entry.id) ?? 0,
                        onPointerDown: (event) => drag.onHandlePointerDown(event, entry.id)
                      }
                    : showTabs && hasCustomTabs && !searchOpen
                      ? {
                          index,
                          dragging: tabOnlyDraggingId === entry.id,
                          settling: false,
                          offset: 0,
                          onPointerDown: (event) => onTabOnlyPointerDown(event, entry.id)
                        }
                      : undefined
                const entrySelection = selectionForEntry(entry)
                const rename = {
                  beginRename: pendingRenameKey === entry.id,
                  onBeginRenameConsumed: () => onClearPendingRename(entry.id)
                }
                if (entry.kind === 'group') {
                  return (
                    <BotSidebarDragFrame id={entry.id} drag={entryDrag} rowRef={rowRef}>
                      <BotGroupRow
                        group={entry.group}
                        home={entry.home}
                        members={botGroupMemberBots(entry.group, tabScoped ? allBots : bots)}
                        isActive={!previewEntryKey && activeGroupId === entry.group.id}
                        onOpen={onOpenBot}
                        onManageMembers={() => onManageGroupMembers(entry.group)}
                        onDelete={() => onDeleteGroup(entry.group)}
                        dragHandle={entryDrag !== undefined}
                        {...rename}
                        selection={entrySelection}
                      />
                    </BotSidebarDragFrame>
                  )
                }
                const props = {
                  bot: entry.bot,
                  home: entry.home,
                  rowRef,
                  isActive: isActiveHome(entry.bot, entry.home.id),
                  onOpen: onOpenBot,
                  drag: entryDrag,
                  alwaysExpanded: singleBotExpanded,
                  ignoreSleepingWorkers: tabScoped,
                  onShortcutWorkersChange,
                  ...rename,
                  selection: entrySelection
                }
                if (EagerEntry) {
                  return <EagerEntry {...props} />
                }
                if (!recoveryEnabled && !BotEntry.isLoaded()) {
                  return fallback
                }
                const loading = { fallback, recoveryEnabled }
                return <BotEntry.WithFallback {...loading} {...props} />
              }}
            />
          ) : null}
          {unresolvedClaims.map(({ claim, bot }) => (
            <BotWindowUnresolvedBotRow
              key={`${claim.hostId}|${claim.botId}`}
              claim={claim}
              bot={bot}
            />
          ))}
          {draggingGroupId !== null && dropIndicatorY !== null && dropTargetTabId === null ? (
            <WorktreeSidebarDropIndicator y={dropIndicatorY} />
          ) : null}
        </>
      )}
    </div>
  )
}
