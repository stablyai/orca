import { sidebarWorkspacePlacement } from '../../bot-sidebar-workspace-placement'
import React, { useEffect, useMemo, useState } from 'react'
import { ChevronDown, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse, CollapsePresence } from '@/components/ui/collapse'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { BotChatWorkspaceLink } from '#shared/bots/chat-tree/bot-chat-tree'
import type { Worktree } from '#shared/worktree/types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getLineageGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  capBotWorkspaceLines,
  countLiveBotWorkspaces
} from '#shared/bots/sidebar/bot-sidebar-workspaces'
import { BotSidebarDragFrame } from '../ordering/BotSidebarDragFrame'
import { BotRow } from './BotRow'
import type { BotSidebarRowSelection } from './BotSidebarRow'
import { BotSidebarChats } from './BotSidebarChats'
import { ChatsReadNote } from '@/components/bots/chat-tree/BotChatRowControls'
import { botListsUnderRow } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { BotLineLive } from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import {
  useBotOwnChatTree,
  useKeptBotChatTree,
  type BotChatTree
} from '../../chat-tree/use-bot-chat-tree'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotOwnChats, useBotStatusWorkers } from '@/lib/bot-own-work'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import {
  useBotLineageChildren,
  useBotLineLive,
  useLiveWorkspaceStatuses
} from '../../work/use-bot-worker-statuses'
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
  ignoreSleepingWorkers = false,
  onShortcutWorkersChange,
  selection,
  asks,
  onReview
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
  ignoreSleepingWorkers?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  selection?: BotSidebarRowSelection
  asks?: number
  onReview?: (bot: Bot) => void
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
  const folded = alwaysExpanded ? false : foldedInStore
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const listsUnderRow = !windowMarkerKey && botListsUnderRow({ folded, hostDown: offline })
  const chatTree = useBotOwnChatTree(listsUnderRow ? bot : null)
  const hasWorkspaceLinks = 'hasChatWorkspaceLinks' in bot && bot.hasChatWorkspaceLinks === true
  const kept = useKeptBotChatTree(
    folded && !offline && !windowMarkerKey && hasWorkspaceLinks ? bot : null,
    folded
  )
  const links = listsUnderRow ? chatTree.workspaceLinks : kept?.workspaceLinks
  const catalog = useAppStoreKeyWhen(
    Boolean(links?.length),
    'worktreesByRepo',
    (rows) => rows,
    undefined
  )
  const parents = useBotLineageChildren(Boolean(links?.length))

  const hostId = bot.hostId
  const placement = useMemo(
    () => sidebarWorkspacePlacement(hostId, links, catalog, parents),
    [hostId, links, catalog, parents]
  )
  const { ordered, workspaces, lineageChildrenByParentIdentity, activeLine } =
    useBotSidebarEntryWorkspaces(bot, home, ignoreSleepingWorkers, placement.roots)
  // The fold lists every worker; its counts are the viewer's own work alone.
  const statusWorkspaces = useBotStatusWorkers(windowMarkerKey ? null : bot, workspaces)
  const workspaceIds = useMemo(
    () => statusWorkspaces.map((worktree) => worktree.id),
    [statusWorkspaces]
  )
  const entryKey = botSidebarEntryKey(bot)
  const failed = chatTree.state === 'failed' || chatTree.refreshFailed
  const loading = listsUnderRow && chatTree.state === 'loading'
  const hasChats = chatTree.chats.length > 0 || failed
  const listOpen = listsUnderRow && !loading && (hasChats || workspaces.length > 0)
  useBotEntryShortcutWorkersLifecycle(onShortcutWorkersChange, entryKey, listsUnderRow)
  useEffect(() => {
    setBotSidebarChildren(entryKey, {
      workspaces: workspaces.length > 0,
      available: !offline && !windowMarkerKey
    })
  }, [entryKey, workspaces.length, offline, windowMarkerKey])
  useEffect(() => {
    if (listsUnderRow && !loading) {
      setBotSidebarChildren(entryKey, { chats: hasChats })
    }
  }, [entryKey, listsUnderRow, loading, hasChats])
  // Once the host answers (or can't), the rows a reveal waits for are as listed as they will get.
  useBotsRevealSettle(entryKey, listsUnderRow && !loading)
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
  return (
    <BotSidebarDragFrame id={entryKey} dragIndex={dragIndex} offline={offline} rowRef={rowRef}>
      <BotRow
        bot={bot}
        home={home}
        isActive={isActive && !chatRowIsCurrent}
        onOpen={onOpen}
        asks={asks}
        onReview={onReview}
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
      <CollapsePresence value={listOpen ? chatTree : null}>
        {(renderedChatTree) => (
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
              chatTree={renderedChatTree}
              workspaceLinksByHost={placement.workspaceLinksByHost}
              linkedChats={placement.linkedChats}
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
      </CollapsePresence>
    </BotSidebarDragFrame>
  )
})

/** An unfolded bot's chats with their workspaces; with no chats read, its workspaces flat.
 *  Nothing until the first read lands, so the workers never flash unfolded before their folded chats. */
export function BotSidebarList({
  bot,
  chatTree,
  linkedChats,
  workspaceLinksByHost,
  workspaces,
  allWorkspaces,
  lineageChildrenByParentIdentity,
  activeLine,
  lineLive,
  onFoldBot,
  onOpen,
  onFrontRowShown,
  allowFold = true,
  onShortcutWorkersChange
}: {
  bot: Bot
  chatTree: BotChatTree
  linkedChats: ReadonlySet<string> | undefined
  workspaceLinksByHost: ReadonlyMap<string, BotChatWorkspaceLink> | undefined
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
}): React.JSX.Element | null {
  const t = useTranslate()
  const ownChats = useBotOwnChats(bot)
  const entryKey = botSidebarEntryKey(bot)
  const {
    showAllWorkspaces,
    toggleWorkspaces,
    chatSteps,
    setChatSteps,
    showOlderChats,
    toggleOlderChats
  } = useBotSidebarPaging(entryKey)
  const loading = chatTree.state === 'loading'
  const hasChats = chatTree.chats.length > 0
  const failed = chatTree.state === 'failed' || chatTree.refreshFailed
  const capped = !loading && !hasChats ? capBotWorkspaceLines(workspaces, activeLine) : null
  const overflow = useMemo(() => {
    if (!capped || capped.hiddenCount === 0) {
      return []
    }
    const visibleSet = new Set(capped.visible)
    return workspaces.filter((worktree) => !visibleSet.has(worktree))
  }, [capped, workspaces])
  const shown = capped ? (showAllWorkspaces ? workspaces : capped.visible) : null
  useBotExpandedShortcutWorkersReport(
    onShortcutWorkersChange,
    entryKey,
    loading || !hasChats,
    shown,
    lineageChildrenByParentIdentity
  )
  if (loading) {
    return null
  }
  const readNote = failed ? <ChatsReadNote key="read-note" retry={chatTree.retry} sidebar /> : null
  if (hasChats) {
    const rows = (
      <BotSidebarChats
        bot={bot}
        tree={chatTree}
        ownChats={ownChats}
        workspaces={workspaces}
        allWorkspaces={allWorkspaces}
        lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
        activeLine={activeLine}
        linkedChats={linkedChats}
        workspaceLinksByHost={workspaceLinksByHost}
        lineLive={lineLive}
        steps={chatSteps}
        onStep={setChatSteps}
        showOlder={showOlderChats}
        onToggleOlder={toggleOlderChats}
        onOpen={onOpen}
        onFrontRowShown={onFrontRowShown}
        onShortcutWorkersChange={onShortcutWorkersChange}
      />
    )
    return (
      <>
        {rows}
        {readNote}
      </>
    )
  }
  if (workspaces.length === 0 || !capped || !shown) {
    return readNote
  }
  return (
    <>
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
      <div className="-ml-1 flex flex-col">
        <div className="flex flex-col gap-1">
          <AttachedWorktreeCards
            roots={capped.visible}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            compactLine
            lineOwnerHostId={bot.hostId}
            onOpen={onOpen}
          />
        </div>
        {overflow.length > 0 ? (
          <Collapse open={showAllWorkspaces}>
            <div className="flex flex-col gap-1 pt-1">
              <AttachedWorktreeCards
                roots={overflow}
                lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
                compactLine
                lineOwnerHostId={bot.hostId}
                onOpen={onOpen}
              />
            </div>
          </Collapse>
        ) : null}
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
      {readNote}
    </>
  )
}
