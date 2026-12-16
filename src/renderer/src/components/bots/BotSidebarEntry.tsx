import { sidebarWorkspacePlacement } from './bot-sidebar-workspace-placement'
import React, { useEffect, useMemo } from 'react'
import { ChevronDown, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { selectDrawsNewWorktreeCards } from '@/store/appearance/worktree-card-style'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatWorkspaceLink } from '../../../../shared/bots/bot-chat-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  capBotWorkspaceLines,
  countLiveBotWorkspaces
} from '../../../../shared/bots/bot-sidebar-workspaces'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { BotRow } from './BotRow'
import type { BotSidebarRowSelection } from './BotSidebarRow'
import { BotSidebarChats } from './BotSidebarChats'
import { botListsUnderRow } from '../../../../shared/bots/bot-sidebar-tree'
import type { BotLineLive } from '../../../../shared/bots/bot-sidebar-chat-groups'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useBotOwnChatTree, useKeptBotChatTree } from './use-bot-chat-tree'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotStatusWorkers } from '@/lib/bot-own-work'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { useBotLineLive, useLiveWorkspaceStatuses } from './use-bot-worker-statuses'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import { setBotSidebarChildren } from './bot-sidebar-child-presence'
import { useBotSidebarPaging } from './bot-sidebar-paging'
import { useBotsRevealSettle } from './bots-sidebar-reveal-context'
import { useBotSidebarEntryWorkspaces } from './use-bot-sidebar-entry-workspaces'
import {
  useBotEntryShortcutWorkersLifecycle,
  useBotExpandedShortcutWorkersReport,
  type BotWindowEntryWorkersHandler
} from './bot-window-scope'
import { appStoreActions } from '@/store/actions'

// The bot row's status lane and gap, so a line's status glyph lands under the bot's avatar.
export const BOT_WORKSPACE_LINE_INDENT = 19
// The new card style's wider lane; the line itself is always a Compact card.
const BOT_WORKSPACE_LINE_INDENT_NEW_CARD_STYLE = 27

/** A bot's row with the workspaces its workers made, one Compact line each under the bot's avatar. */
/** The Bots section's reorder, which measures each entry, workspaces included, by these attributes. */
export type BotSidebarEntryDrag = {
  index: number
  dragging: boolean
  /** Some bot is dragging, so rows slide to their drop offsets. */
  settling: boolean
  /** How far this row slides to open the drop gap. */
  offset: number
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void
}

export { useBotSidebarEntryWorkspaces }

export function BotSidebarEntry({
  bot,
  home,
  isActive,
  onOpen,
  drag,
  beginRename = false,
  onBeginRenameConsumed,
  alwaysExpanded = false,
  ignoreSleepingWorkers = false,
  onShortcutWorkersChange,
  selection
}: {
  bot: Bot
  home: FolderWorkspace
  isActive: boolean
  onOpen: () => void
  drag?: BotSidebarEntryDrag
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
  alwaysExpanded?: boolean
  ignoreSleepingWorkers?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
  selection?: BotSidebarRowSelection
}): React.JSX.Element {
  // A disconnected server's row keeps its place in a drag but can't start one: nothing can save it.
  const offline = useBotHostOffline(bot.hostId)
  const homeKey = folderWorkspaceKey(home.id)
  const ownershipIndex = useWindowOwnershipIndex()
  const windowMarkerKey = getSidebarWorkspaceMarkerWindowKey(homeKey, bot.hostId, ownershipIndex)
  const frameDrag = drag && offline ? { ...drag, onPointerDown: ignorePointerDown } : drag
  const groupKey = getLineageGroupKey(homeKey)
  const foldedInStore = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    collapsedGroups.has(groupKey)
  )
  const folded = alwaysExpanded ? false : foldedInStore
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const newCardStyle = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawsNewWorktreeCards
  )
  const listsUnderRow = !windowMarkerKey && botListsUnderRow({ folded, hostDown: offline })
  const tree = useBotOwnChatTree(listsUnderRow ? bot : null)
  const kept = useKeptBotChatTree(offline || windowMarkerKey ? null : bot, folded)
  const links = kept?.workspaceLinks ?? tree.workspaceLinks
  const catalog = useAppStoreKeyWhen(
    Boolean(links?.length),
    'worktreesByRepo',
    (rows) => rows,
    undefined
  )
  const parents = useAppStoreWithHostStatuses((s, statuses) =>
    links?.length ? selectSidebarChildrenByParentIdentity(s, statuses) : undefined
  )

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
  useBotEntryShortcutWorkersLifecycle(onShortcutWorkersChange, entryKey, listsUnderRow)
  useEffect(() => {
    setBotSidebarChildren(entryKey, {
      workspaces: workspaces.length > 0,
      available: !offline && !windowMarkerKey
    })
  }, [entryKey, workspaces.length, offline, windowMarkerKey])
  const statuses = useLiveWorkspaceStatuses(workspaceIds)
  const lineLive = useBotLineLive(statuses)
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
    <BotSidebarDragFrame id={botSidebarEntryKey(bot)} drag={frameDrag}>
      <BotRow
        bot={bot}
        home={home}
        isActive={isActive}
        onOpen={onOpen}
        windowMarkerKey={windowMarkerKey}
        dragHandle={drag !== undefined && !offline}
        beginRename={beginRename}
        onBeginRenameConsumed={onBeginRenameConsumed}
        selection={selection}
        // A popped-out bot or down host's bot is its row alone, so it has nothing to fold.
        fold={
          alwaysExpanded || offline || windowMarkerKey
            ? null
            : {
                folded,
                total: workspaces.length,
                counts: countLiveBotWorkspaces(statuses.values()),
                onToggle: () => toggleCollapsedGroup(groupKey)
              }
        }
      />
      {!listsUnderRow ? null : (
        <div
          className={cn(
            // Nested workspace rows' spacing, so a selected row's highlight clears its neighbours.
            'flex flex-col gap-1 pt-1 pb-2 transition-opacity duration-200 empty:hidden',
            bot.paused && 'opacity-60'
          )}
          style={{
            marginLeft: newCardStyle
              ? BOT_WORKSPACE_LINE_INDENT_NEW_CARD_STYLE
              : BOT_WORKSPACE_LINE_INDENT
          }}
        >
          <BotSidebarList
            bot={bot}
            chatTree={tree}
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
            onShortcutWorkersChange={onShortcutWorkersChange}
          />
        </div>
      )}
    </BotSidebarDragFrame>
  )
}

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
  allowFold = true,
  onShortcutWorkersChange
}: {
  bot: Bot
  chatTree: ReturnType<typeof useBotOwnChatTree>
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
  allowFold?: boolean
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
}): React.JSX.Element | null {
  const t = useTranslate()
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
    return null
  }
  if (hasChats) {
    return (
      <BotSidebarChats
        bot={bot}
        tree={chatTree}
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
        onShortcutWorkersChange={onShortcutWorkersChange}
      />
    )
  }
  if (workspaces.length === 0 || !capped || !shown) {
    return null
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
      <AttachedWorktreeCards
        roots={shown}
        lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
        compactLine
        lineOwnerHostId={bot.hostId}
        onOpen={onOpen}
      />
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

function ignorePointerDown(): void {}

/** One entry of the Bots section's reorder, a bot's or a group's; the drag measures this frame. */
export function BotSidebarDragFrame({
  id,
  drag,
  children
}: {
  id: string
  drag: BotSidebarEntryDrag | undefined
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex flex-col',
        // The floating copy is the affordance, as for a dragged workspace row.
        drag?.dragging && 'pointer-events-none opacity-0'
      )}
      data-bot-sidebar-entry={id}
      data-project-group-header-id={drag ? id : undefined}
      data-project-group-header-index={drag?.index}
      data-project-group-header-bucket={drag ? ROOT_PROJECT_GROUP_HEADER_BUCKET : undefined}
      onPointerDown={drag?.onPointerDown}
    >
      {/* Only the content slides, so the drag keeps measuring the frame where it stands. */}
      <div
        className={cn(
          'flex flex-col',
          drag?.settling && 'transition-transform duration-150 ease-out will-change-transform'
        )}
        style={drag?.offset ? { transform: `translateY(${drag.offset}px)` } : undefined}
      >
        {children}
      </div>
    </div>
  )
}
