import React, { useEffect, useMemo } from 'react'
import { ChevronDown, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { selectDrawsNewWorktreeCards } from '@/store/appearance/worktree-card-style'
import type { Bot } from '../../../../shared/bot-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  capBotWorkspaceLines,
  countLiveBotWorkspaces
} from '../../../../shared/bots/bot-sidebar-workspaces'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { BotRow } from './BotRow'
import { BotSidebarChats } from './BotSidebarChats'
import { botListsUnderRow } from '../../../../shared/bots/bot-sidebar-tree'
import { useBotOwnChatTree } from './use-bot-chat-tree'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotStatusWorkers } from '@/lib/bot-own-work'
import { useBotWorkspaceOrder } from './use-bot-workspace-order'
import { selectIsSleepingWorktree } from '@/components/sidebar/workspace-actions/sleep/use-worktree-sleep-state'
import { useBotWorkerWorkspaces, useLiveWorkspaceStatuses } from './use-bot-worker-statuses'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { observeBotActiveLine } from './bot-auto-unfold-memory'
import { setBotSidebarChildren } from './bot-sidebar-child-presence'
import { useBotSidebarPaging } from './bot-sidebar-paging'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useBotsRevealSettle } from './bots-sidebar-reveal-context'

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

type SleepingStateInput = Parameters<typeof selectIsSleepingWorktree>[0]

function createSleepingIdsSelector(
  hideSleeping: boolean,
  ordered: readonly Worktree[],
  activeLine: Worktree | undefined
): (s: SleepingStateInput) => string {
  let prevUnified: unknown
  let prevSleptAt: unknown
  let prevTabs: unknown
  let prevPtys: unknown
  let prevBrowser: unknown
  let prevStatus: unknown
  let prevEpoch: number | undefined
  let cached = ''
  return (s: SleepingStateInput): string => {
    if (!hideSleeping) {
      return ''
    }
    if (
      s.unifiedTabsByWorktree === prevUnified &&
      s.structuredChatSleptAtByPaneKey === prevSleptAt &&
      s.tabsByWorktree === prevTabs &&
      s.ptyIdsByTabId === prevPtys &&
      s.browserTabsByWorktree === prevBrowser &&
      s.agentStatusEpoch === prevEpoch &&
      s.agentStatusByPaneKey === prevStatus
    ) {
      return cached
    }
    prevUnified = s.unifiedTabsByWorktree
    prevSleptAt = s.structuredChatSleptAtByPaneKey
    prevTabs = s.tabsByWorktree
    prevPtys = s.ptyIdsByTabId
    prevBrowser = s.browserTabsByWorktree
    prevStatus = s.agentStatusByPaneKey
    prevEpoch = s.agentStatusEpoch
    let result = ''
    for (const worktree of ordered) {
      if (worktree !== activeLine && selectIsSleepingWorktree(s, worktree.id)) {
        result = result ? `${result}\n${worktree.id}` : worktree.id
      }
    }
    cached = result
    return cached
  }
}

export function BotSidebarEntry({
  bot,
  home,
  isActive,
  onOpen,
  drag,
  beginRename = false,
  onBeginRenameConsumed
}: {
  bot: Bot
  home: FolderWorkspace
  isActive: boolean
  onOpen: () => void
  drag?: BotSidebarEntryDrag
  beginRename?: boolean
  onBeginRenameConsumed?: () => void
}): React.JSX.Element {
  // A disconnected server's row keeps its place in a drag but can't start one: nothing can save it.
  const offline = useBotHostOffline(bot.hostId)
  const frameDrag = drag && offline ? { ...drag, onPointerDown: ignorePointerDown } : drag
  const groupKey = getLineageGroupKey(folderWorkspaceKey(home.id))
  const folded = useAppStore((s) => s.collapsedGroups.has(groupKey))
  // A chat row can only own the highlight when the front tab is one of this bot's chats: an
  // agent session in the bot's home workspace. An editor tab (e.g. SOUL.md) or no tab keeps
  // the card highlighted, so the entry never ends up with nothing highlighted.
  const chatRowActive = useAppStore((s) => {
    const activeKey = s.activeWorkspaceKey ?? s.activeWorktreeId
    if (
      !activeKey ||
      physicalWorkspaceOf(activeKey) !== folderWorkspaceKey(bot.folderWorkspaceId)
    ) {
      return false
    }
    const tab = selectFrontTab(s)
    return tab?.contentType === 'agent-session'
  })
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const newCardStyle = useAppStore(selectDrawsNewWorktreeCards)
  // Full-page Tasks/Activity views have no open workspace line, as in AttachedWorktreeCards.
  const activeWorktreeId = useAppStore((s) =>
    s.activeView === 'tasks' || s.activeView === 'activity'
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const activeHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId ?? null)
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)
  const ordered = useBotWorkspaceOrder(childWorktrees)
  // The open workspace's line, or the line it is nested under, so that line stays listed too.
  const activeLine = useMemo(() => {
    const active = { worktreeId: activeWorktreeId, hostId: activeHostId }
    return activeWorktreeId
      ? ordered.find(
          (worktree) =>
            isActiveSidebarWorkspace(worktree, active) ||
            lineHoldsActive(worktree, lineageChildrenByParentIdentity, active)
        )
      : undefined
  }, [ordered, lineageChildrenByParentIdentity, activeWorktreeId, activeHostId])
  const hideSleeping = useAppStore((s) => s.botSidebarView.hideSleepingWorkers)
  // Memoize against the sleep-state slices so unrelated store writes return in O(1) without allocating.
  const selectSleepingIds = useMemo(
    () => createSleepingIdsSelector(hideSleeping, ordered, activeLine),
    [hideSleeping, ordered, activeLine]
  )
  const sleepingIds = useAppStore(selectSleepingIds)
  const workspaces = useMemo(() => {
    if (!sleepingIds) {
      return ordered
    }
    const sleeping = new Set(sleepingIds.split('\n'))
    return ordered.filter((worktree) => !sleeping.has(worktree.id))
  }, [ordered, sleepingIds])
  // The fold lists every worker; its counts are the viewer's own work alone.
  const statusWorkspaces = useBotStatusWorkers(bot, workspaces)
  const workspaceIds = useMemo(
    () => statusWorkspaces.map((worktree) => worktree.id),
    [statusWorkspaces]
  )
  const entryKey = botSidebarEntryKey(bot)
  useEffect(() => {
    setBotSidebarChildren(entryKey, { workspaces: workspaces.length > 0, available: !offline })
  }, [entryKey, workspaces.length, offline])
  const statuses = useLiveWorkspaceStatuses(workspaceIds)
  const activeLineId = activeLine?.id ?? null
  // Its project lists the line too while Hide bot workspaces is off, so only unfold when the bot is its sole listing.
  const listedOnlyHere = useAppStore((s) => s.hideBotCreatedWorkspaces !== false)
  useEffect(() => {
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
  }, [activeLineId, groupKey, listedOnlyHere, toggleCollapsedGroup])
  return (
    <BotSidebarDragFrame id={botSidebarEntryKey(bot)} drag={frameDrag}>
      <BotRow
        bot={bot}
        home={home}
        // Let a chat row own the active state only when the chat list is showing and one of this
        // bot's chats is the front tab; otherwise the card keeps the highlight (folded, down host,
        // or an editor tab such as SOUL.md), so nothing ends up unhighlighted.
        isActive={isActive && !(botListsUnderRow({ folded, hostDown: offline }) && chatRowActive)}
        onOpen={onOpen}
        dragHandle={drag !== undefined && !offline}
        beginRename={beginRename}
        onBeginRenameConsumed={onBeginRenameConsumed}
        // A down host's bot is its row alone, so it has nothing to fold.
        fold={
          offline
            ? null
            : {
                folded,
                total: workspaces.length,
                counts: countLiveBotWorkspaces(statuses),
                onToggle: () => toggleCollapsedGroup(groupKey)
              }
        }
      />
      {/* Folded, the bot reads nothing from its host. */}
      {!botListsUnderRow({ folded, hostDown: offline }) ? null : (
        <div
          className={cn(
            // Nested workspace rows' spacing, so a selected row's highlight clears its neighbours.
            'flex flex-col gap-1 transition-opacity duration-200',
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
            workspaces={workspaces}
            allWorkspaces={ordered}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            activeLine={activeLine}
            onFoldBot={() => toggleCollapsedGroup(groupKey)}
            onOpen={onOpen}
          />
        </div>
      )}
    </BotSidebarDragFrame>
  )
}

/** An unfolded bot's chats with their workspaces; with no chats read, its workspaces flat.
 *  Nothing until the first read lands, so the workers never flash unfolded before their folded chats. */
function BotSidebarList({
  bot,
  workspaces,
  allWorkspaces,
  lineageChildrenByParentIdentity,
  activeLine,
  onFoldBot,
  onOpen
}: {
  bot: Bot
  workspaces: Worktree[]
  /** Every worker line, sleeping ones too, for what the fold of old chats must see. */
  allWorkspaces: readonly Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
  onFoldBot: () => void
  onOpen: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const chatTree = useBotOwnChatTree(bot)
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
  if (chatTree.state === 'loading') {
    return null
  }
  if (chatTree.chats.length > 0) {
    return (
      <BotSidebarChats
        bot={bot}
        tree={chatTree}
        workspaces={workspaces}
        allWorkspaces={allWorkspaces}
        lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
        activeLine={activeLine}
        steps={chatSteps}
        onStep={setChatSteps}
        showOlder={showOlderChats}
        onToggleOlder={toggleOlderChats}
        onOpen={onOpen}
      />
    )
  }
  if (workspaces.length === 0) {
    return null
  }
  const capped = capBotWorkspaceLines(workspaces, activeLine)
  const shown = showAllWorkspaces ? workspaces : capped.visible
  return (
    <>
      {/* Names the lines as workspaces, so they don't read as the bot's chat threads; clicking folds them. */}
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

/** Whether the open workspace is nested anywhere under `line`. */
function lineHoldsActive(
  line: Worktree,
  childrenByParent: ReadonlyMap<string, Worktree[]>,
  active: { worktreeId: string | null; hostId: ExecutionHostId | null }
): boolean {
  const seen = new Set<string>()
  const queue = [...(childrenByParent.get(getWorktreeHostIdentity(line)) ?? [])]
  for (let index = 0; index < queue.length; index += 1) {
    const child = queue[index]!
    const identity = getWorktreeHostIdentity(child)
    if (seen.has(identity)) {
      continue
    }
    seen.add(identity)
    if (isActiveSidebarWorkspace(child, active)) {
      return true
    }
    queue.push(...(childrenByParent.get(identity) ?? []))
  }
  return false
}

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
