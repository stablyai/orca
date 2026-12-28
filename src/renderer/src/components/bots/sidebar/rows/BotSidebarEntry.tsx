import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, GitBranch, House } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../../shared/bot-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getLineageGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  capBotWorkspaceLines,
  countLiveBotWorkspaces
} from '../../../../../../shared/bots/sidebar/bot-sidebar-workspaces'
import { botErrorMessage } from '../../core/bot-presentation'
import { startAndOpenBotChat } from '../../chats/bot-session-open'
import { useBotHomeStatus } from '../../home-chat/use-bot-home-status'
import {
  resolveWorkspaceAction,
  startWorkspaceAgentSession
} from '../../work/workspace-agent-target'
import { BotSidebarDragFrame } from '../ordering/BotSidebarDragFrame'
import { BotRow } from './BotRow'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from './BotRowText'
import type { BotSidebarRowSelection } from './BotSidebarRow'
import { BotSidebarChats } from './BotSidebarChats'
import { botListsUnderRow } from '../../../../../../shared/bots/sidebar/bot-sidebar-tree'
import type { BotLineLive } from '../../../../../../shared/bots/sidebar/bot-sidebar-chat-groups'
import { useBotOwnChatTree } from '../../chat-tree/use-bot-chat-tree'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotOwnChats, useBotStatusWorkers } from '@/lib/bot-own-work'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useBotLineLive, useLiveWorkspaceStatuses } from '../../work/use-bot-worker-statuses'
import { observeBotActiveLine } from '../bot-auto-unfold-memory'
import { setBotSidebarChildren } from '../bot-sidebar-child-presence'
import { useBotSidebarPaging } from '../bot-sidebar-paging'
import { useBotsRevealSettle } from '../bots-sidebar-reveal-context'
import { useBotSidebarEntryWorkspaces } from './use-bot-sidebar-entry-workspaces'
import {
  useBotEntryShortcutWorkersLifecycle,
  useBotExpandedShortcutWorkersReport,
  type BotWindowEntryWorkersHandler
} from '../../hosts/bot-window-scope'
import { appStoreActions } from '@/store/actions'

// One small step in from the bot's avatar, so its chats read as nested and titles keep their room.
export const BOT_WORKSPACE_LINE_INDENT = 16

export { useBotSidebarEntryWorkspaces }

function startSideChatForBot(bot: Bot): void {
  const resolved = resolveWorkspaceAction(bot)
  startAndOpenBotChat(
    resolved.agent,
    () => startWorkspaceAgentSession(resolved.agent, { agent: bot.agent }, resolved.workspaceId),
    (error) => void toast.error(botErrorMessage(error))
  )
}

/** Flat fallback Home Chat row shown under a Project when the chat tree is loading, empty, or offline. */
function EmbeddedProjectBotHomeRow({
  bot,
  isActive,
  offline,
  homeStatus
}: {
  bot: Bot
  isActive: boolean
  offline: boolean
  homeStatus: 'error' | 'paused' | null
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('bots.chats.home', 'Home Chat')
  const open = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    void openBotHomeTab(bot)
  }
  const statusLabel = offline ? (
    <span>{t('bots.row.offline', 'Offline')}</span>
  ) : homeStatus === 'error' ? (
    <span className="text-destructive">{t('bots.chats.failedState', 'Failed')}</span>
  ) : homeStatus === 'paused' ? (
    <span>{t('bots.row.paused', 'Paused')}</span>
  ) : null
  return (
    <div
      role="button"
      data-bot-sidebar-chat="home-fallback"
      aria-label={title}
      aria-current={isActive ? 'true' : undefined}
      tabIndex={0}
      className={cn(
        'group/bot-chat flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md pl-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
        BOT_ROW_END_CLASS_NAME.line,
        isActive ? 'bg-worktree-sidebar-foreground/10' : 'worktree-sidebar-card-hover'
      )}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open(event)
        }
      }}
    >
      <span className="relative flex size-3 shrink-0 items-center justify-center" aria-hidden>
        <House className="size-3 text-muted-foreground" />
        {!offline && homeStatus === 'error' ? (
          <span className="absolute -right-[3px] -bottom-[3px] block size-[7px] rounded-full bg-destructive" />
        ) : null}
      </span>
      <BotRowText value={statusLabel}>
        <span className={cn('min-w-0 truncate text-foreground', isActive && 'font-semibold')}>
          {title}
        </span>
      </BotRowText>
    </div>
  )
}

/** A bot's row with the workspaces its workers made, one Compact line each under the bot's avatar. */
export const BotSidebarEntry = React.memo(function BotSidebarEntry({
  bot,
  home,
  isActive,
  isPreviewed = false,
  onOpen,
  dragIndex,
  rowRef,
  beginRename = false,
  onBeginRenameConsumed,
  alwaysExpanded = false,
  embeddedInProject = false,
  ignoreSleepingWorkers = false,
  onShortcutWorkersChange,
  selection,
  asks
}: {
  bot: Bot
  home: FolderWorkspace
  isActive: boolean
  /** A held Previous/Next key is on this bot's card. */
  isPreviewed?: boolean
  onOpen: () => void
  dragIndex?: number
  rowRef?: React.Ref<HTMLDivElement>
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  alwaysExpanded?: boolean
  /** Renders flat Home Chat and child chats directly under a Project header without a nested Bot header card. */
  embeddedInProject?: boolean
  ignoreSleepingWorkers?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  selection?: BotSidebarRowSelection
  asks?: number
}): React.JSX.Element {
  // A disconnected server's row keeps its place in a drag but can't start one: nothing can save it.
  const offline = useBotHostOffline(bot.hostId)
  const homeKey = folderWorkspaceKey(home.id)
  const ownershipIndex = useWindowOwnershipIndex()
  const windowMarkerKey = getSidebarWorkspaceMarkerWindowKey(homeKey, bot.hostId, ownershipIndex)
  const groupKey = getLineageGroupKey(homeKey)
  const foldedInStore = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    collapsedGroups.has(groupKey)
  )
  const folded = alwaysExpanded || embeddedInProject ? false : foldedInStore
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const { ordered, workspaces, lineageChildrenByParentIdentity, activeLine } =
    useBotSidebarEntryWorkspaces(bot, home, ignoreSleepingWorkers)
  const homeActivityStatus = useBotHomeStatus(bot, homeKey, {
    skipHostReads: !embeddedInProject || Boolean(windowMarkerKey)
  })
  const embeddedHomeStatus: 'error' | 'paused' | null = !embeddedInProject
    ? null
    : homeActivityStatus === 'failed'
      ? 'error'
      : bot.paused
        ? 'paused'
        : null
  const handleNewHomeChat = useCallback(() => startSideChatForBot(bot), [bot])
  const handleOpenBotSettings = useCallback(() => openBotSettings(bot), [bot])
  // The fold lists every worker; its counts are the viewer's own work alone.
  const statusWorkspaces = useBotStatusWorkers(windowMarkerKey ? null : bot, workspaces)
  const workspaceIds = useMemo(
    () => statusWorkspaces.map((worktree) => worktree.id),
    [statusWorkspaces]
  )
  const entryKey = botSidebarEntryKey(bot)
  const listsUnderRow = !windowMarkerKey && botListsUnderRow({ folded, hostDown: offline })
  useBotEntryShortcutWorkersLifecycle(onShortcutWorkersChange, entryKey, listsUnderRow)
  useEffect(() => {
    setBotSidebarChildren(entryKey, {
      workspaces: workspaces.length > 0,
      available: !offline && !windowMarkerKey
    })
  }, [entryKey, workspaces.length, offline, windowMarkerKey])
  const statuses = useLiveWorkspaceStatuses(workspaceIds)
  const liveCounts = countLiveBotWorkspaces(statuses.values())
  const lineLive = useBotLineLive(statuses)
  const [frontRowShown, setFrontRowShown] = useState(false)
  // The chat in front marks its own row, so the card marks itself only when that row is not listed.
  const chatRowIsCurrent = isActive && !isPreviewed && frontRowShown
  const activeLineId = activeLine?.id ?? null
  // Its project lists the line too while Hide bot workspaces is off, so only unfold when the bot is its sole listing.
  const listedOnlyHere = useAppStoreKey(
    'hideBotCreatedWorkspaces',
    (hideBotCreatedWorkspaces) => hideBotCreatedWorkspaces !== false
  )
  useEffect(() => {
    if (windowMarkerKey) {
      return
    }
    // Only on a change it sees: mounting again unchanged keeps a fold the owner chose (Collapse all bots).
    const changed = observeBotActiveLine(groupKey, activeLineId, listedOnlyHere)
    if (
      changed &&
      listedOnlyHere &&
      activeLineId &&
      useAppStore.getState().collapsedGroups.has(groupKey)
    ) {
      toggleCollapsedGroup(groupKey)
    }
  }, [activeLineId, groupKey, listedOnlyHere, toggleCollapsedGroup, windowMarkerKey])
  if (embeddedInProject) {
    const fallbackHomeRow = (
      <EmbeddedProjectBotHomeRow
        bot={bot}
        isActive={isActive}
        offline={offline}
        homeStatus={embeddedHomeStatus}
      />
    )
    return (
      <div
        className={cn(
          'flex flex-col gap-0.5 py-0.5 transition-opacity duration-200',
          bot.paused && 'opacity-60'
        )}
      >
        {!listsUnderRow ? (
          fallbackHomeRow
        ) : (
          <BotSidebarList
            bot={bot}
            workspaces={workspaces}
            allWorkspaces={ordered}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            activeLine={activeLine}
            lineLive={lineLive}
            allowFold={false}
            onOpen={onOpen}
            onFrontRowShown={setFrontRowShown}
            onShortcutWorkersChange={onShortcutWorkersChange}
            homeStatus={embeddedHomeStatus}
            onNewHomeChat={handleNewHomeChat}
            onOpenBotSettings={handleOpenBotSettings}
            fallbackHomeRow={fallbackHomeRow}
          />
        )}
      </div>
    )
  }
  return (
    <BotSidebarDragFrame id={entryKey} dragIndex={dragIndex} offline={offline} rowRef={rowRef}>
      <BotRow
        bot={bot}
        home={home}
        isActive={isActive && !chatRowIsCurrent}
        onOpen={onOpen}
        asks={asks}
        windowMarkerKey={windowMarkerKey}
        windowMarkerCounts={liveCounts}
        dragHandle={dragIndex !== undefined && !offline}
        beginRename={beginRename}
        onBeginRenameConsumed={onBeginRenameConsumed}
        // A plain click also selects the card, which would draw as a second highlight beside the row's.
        selection={
          selection && chatRowIsCurrent && !selection.isBatchSelection
            ? { ...selection, isMultiSelected: false }
            : selection
        }
        // A popped-out bot or down host's bot is its row alone, so it has nothing to fold.
        fold={
          alwaysExpanded || offline || windowMarkerKey
            ? null
            : {
                folded,
                total: workspaces.length,
                counts: liveCounts,
                onToggle: () => toggleCollapsedGroup(groupKey)
              }
        }
      />
      {/* Folded or popped out to another window, the bot reads nothing from its host. */}
      {!listsUnderRow ? null : (
        <div
          className={cn(
            // Nested workspace rows' spacing, so a selected row's highlight clears its neighbours.
            'flex flex-col gap-1 pt-1 pb-2 transition-opacity duration-200 empty:hidden',
            bot.paused && 'opacity-60'
          )}
          style={{ marginLeft: BOT_WORKSPACE_LINE_INDENT }}
        >
          <BotSidebarList
            bot={bot}
            workspaces={workspaces}
            allWorkspaces={ordered}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            activeLine={activeLine}
            lineLive={lineLive}
            allowFold={!alwaysExpanded}
            onFoldBot={alwaysExpanded ? undefined : () => toggleCollapsedGroup(groupKey)}
            onOpen={onOpen}
            onFrontRowShown={setFrontRowShown}
            onShortcutWorkersChange={onShortcutWorkersChange}
          />
        </div>
      )}
    </BotSidebarDragFrame>
  )
})

/** An unfolded bot's chats with their workspaces; with no chats read, its workspaces flat.
 *  Nothing until the first read lands, so the workers never flash unfolded before their folded chats. */
export function BotSidebarList({
  bot,
  workspaces,
  allWorkspaces,
  lineageChildrenByParentIdentity,
  activeLine,
  lineLive,
  onFoldBot,
  onOpen,
  onFrontRowShown,
  allowFold = true,
  onShortcutWorkersChange,
  homeStatus = null,
  onNewHomeChat,
  onOpenBotSettings,
  fallbackHomeRow = null
}: {
  bot: Bot
  workspaces: Worktree[]
  /** Every worker line, sleeping ones too, for what the fold of old chats must see. */
  allWorkspaces: readonly Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
  lineLive: BotLineLive
  onFoldBot?: () => void
  onOpen: () => void
  onFrontRowShown: (shown: boolean) => void
  allowFold?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  homeStatus?: 'error' | 'paused' | null
  onNewHomeChat?: () => void
  onOpenBotSettings?: () => void
  fallbackHomeRow?: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const chatTree = useBotOwnChatTree(bot)
  const ownChats = useBotOwnChats(bot)
  const entryKey = botSidebarEntryKey(bot)
  useEffect(() => {
    if (chatTree.state === 'ready') {
      setBotSidebarChildren(entryKey, { chats: chatTree.chats.length > 0 })
    }
  }, [entryKey, chatTree.state, chatTree.chats.length])
  const {
    showAllWorkspaces,
    toggleWorkspaces,
    chatSteps,
    setChatSteps,
    showOlderChats,
    toggleOlderChats
  } = useBotSidebarPaging(entryKey)
  // Once the host answers (or can't), the rows a reveal waits for are as listed as they will get.
  useBotsRevealSettle(entryKey, chatTree.state !== 'loading')
  const loading = chatTree.state === 'loading'
  const hasChats = chatTree.chats.length > 0
  const capped = !loading && !hasChats ? capBotWorkspaceLines(workspaces, activeLine) : null
  const shown = capped ? (showAllWorkspaces ? workspaces : capped.visible) : null
  useBotExpandedShortcutWorkersReport(
    onShortcutWorkersChange,
    entryKey,
    loading || !hasChats,
    shown,
    lineageChildrenByParentIdentity
  )
  if (loading) {
    return fallbackHomeRow ? <>{fallbackHomeRow}</> : null
  }
  if (hasChats) {
    return (
      <BotSidebarChats
        bot={bot}
        tree={chatTree}
        ownChats={ownChats}
        workspaces={workspaces}
        allWorkspaces={allWorkspaces}
        lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
        activeLine={activeLine}
        lineLive={lineLive}
        steps={chatSteps}
        onStep={setChatSteps}
        showOlder={showOlderChats}
        onToggleOlder={toggleOlderChats}
        onOpen={onOpen}
        onFrontRowShown={onFrontRowShown}
        onShortcutWorkersChange={onShortcutWorkersChange}
        homeStatus={homeStatus}
        onNewHomeChat={onNewHomeChat}
        onOpenBotSettings={onOpenBotSettings}
      />
    )
  }
  if (workspaces.length === 0 || !capped || !shown) {
    return fallbackHomeRow ? <>{fallbackHomeRow}</> : null
  }
  return (
    <>
      {fallbackHomeRow}
      {/* Names the lines as workspaces, so they don't read as the bot's chat threads; clicking folds them. */}
      {allowFold && onFoldBot ? (
        <button
          type="button"
          className="flex min-w-0 cursor-pointer items-center gap-1 self-start rounded-sm pt-0.5 pb-px pl-1 text-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          aria-expanded
          onClick={onFoldBot}
        >
          <GitBranch className="size-2.5 shrink-0" />
          <span className="truncate">
            {t('bots.workspaces.heading', 'Workspaces · {{total}}', {
              total: workspaces.length
            })}
          </span>
          <ChevronDown className="size-2.5 shrink-0" />
        </button>
      ) : (
        <div className="flex min-w-0 items-center gap-1 pt-0.5 pb-px pl-1 text-2xs text-muted-foreground">
          <GitBranch className="size-2.5 shrink-0" />
          <span className="truncate">
            {t('bots.workspaces.heading', 'Workspaces · {{total}}', {
              total: workspaces.length
            })}
          </span>
        </div>
      )}
      <div className="-ml-1 flex flex-col gap-1">
        <AttachedWorktreeCards
          roots={shown}
          lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
          compactLine
          lineOwnerHostId={bot.hostId}
          onOpen={onOpen}
        />
      </div>
      {capped.hiddenCount > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-1 self-start"
          onClick={toggleWorkspaces}
        >
          <span className="text-muted-foreground">
            {showAllWorkspaces
              ? t('bots.workspaces.showFewer', 'Show fewer')
              : t('bots.workspaces.showMore', 'Show {{count}} more', {
                  count: capped.hiddenCount
                })}
          </span>
        </Button>
      ) : null}
    </>
  )
}
