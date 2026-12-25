import { useBotHostDown } from '@/lib/bot-host-views'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { ArrowUpLeft } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import { botChatFoldKey } from '#shared/bots/bot-chat-tree'
import {
  groupSidebarBotChatsByHierarchy,
  type BotSidebarChatHierarchyNode
} from '../../../../shared/bots/bot-chat-hierarchy'
import { OLDER_BOT_CHATS_MIN } from '../../../../shared/bots/bot-sidebar-older-chats'
import {
  botLiveWorkspaceIds,
  botSidebarListedChats,
  type BotLineLive
} from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import { buildBotSidebarTree } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'
import { useBotWorkerLines } from './work/use-bot-worker-lines'
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import type { BotChatTree } from './chat-tree/use-bot-chat-tree'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import {
  findFoldedRevealChatId,
  findRevealWorkerChatId,
  toRevealHeld,
  useBotsRevealRequest
} from './sidebar/bots-sidebar-reveal-context'
import { BotSidebarOlderToggle, olderRowView } from './sidebar/BotSidebarOlderChats'
import {
  useBotHomeFrontTab,
  useBotSidebarOlderChats,
  useListHold
} from './sidebar/use-bot-sidebar-older-chats'
import {
  useBotExpandedShortcutWorkersReport,
  type BotWindowEntryWorkersHandler
} from './hosts/bot-window-scope'
import {
  BotSidebarChat,
  findFoldedAncestorChatIds,
  hierarchyEveryChatIn,
  hierarchyShowsChat,
  visibleNodeWorkers
} from './BotSidebarChatItem'
import { useBotChatHierarchyDrag } from './use-bot-chat-hierarchy-drag'
import { appStoreActions } from '@/store/actions'

/** Not a chat id: chat ids are session ids. */
const OLDER_TOGGLE_KEY = '\u0000older-toggle'

/** The bot's open chat tabs in the panel's order, each with the workspaces its workers have, nested by
 *  indent; settled ones a day old fold under one "Show N older" link. */
export function BotSidebarChats({
  bot,
  tree,
  workspaces,
  allWorkspaces,
  lineageChildrenByParentIdentity,
  activeLine,
  lineLive,
  steps,
  onStep,
  showOlder,
  onToggleOlder,
  onOpen,
  onFrontRowShown,
  onShortcutWorkersChange
}: {
  bot: Bot
  tree: BotChatTree
  /** The bot's lines in Smart order, sleeping ones already left out. */
  workspaces: readonly Worktree[]
  /** Every line, sleeping ones too: attention under a hidden line still keeps its chat listed. */
  allWorkspaces: readonly Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
  /** The viewer's own live lines; one whose chat is not listed shows under Home Chat. */
  lineLive?: BotLineLive
  steps: Readonly<Record<string, number>>
  onStep: (chatId: string, steps: number) => void
  showOlder: boolean
  onToggleOlder: () => void
  onOpen: () => void
  /** Whether one of the rows drawn here is the chat in front. */
  onFrontRowShown?: (shown: boolean) => void
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
}): React.JSX.Element | null {
  const { chats, workspaceChats, workspaceChatsByHost: byHost } = tree
  // Only this bot's chats' folds, so a fold anywhere else re-renders nothing here.
  // Only the chats it lists, keyed once per chat list, not on every store write the selector runs for.
  const listed = useMemo(() => botSidebarListedChats(chats), [chats])
  const foldKeys = useMemo(
    () => listed.map((chat) => botChatFoldKey(bot.hostId, bot.id, chat.chatId)),
    [listed, bot.hostId, bot.id]
  )
  const folds = useAppStoreFields(
    ['botChatFolds'],
    useShallow((s) => foldKeys.map((key) => s.botChatFolds[key]))
  )
  const foldById = useMemo(
    () => new Map(listed.map((chat, index) => [chat.chatId, folds[index]])),
    [listed, folds]
  )
  const { hostId } = bot
  const view = useMemo(
    () =>
      buildBotSidebarTree({
        chats,
        workspaces,
        workspaceChats,
        workspaceChatsByHost: byHost,
        botHostId: hostId,
        foldOf: (chatId) => foldById.get(chatId),
        stepsOf: (chatId) => steps[chatId] ?? 0,
        activeLine,
        lineLive
      }),
    [chats, workspaceChats, byHost, hostId, workspaces, foldById, steps, activeLine, lineLive]
  )
  const hierarchyRoots = useMemo(() => groupSidebarBotChatsByHierarchy(view.chats), [view.chats])
  // A reveal of a worker line or child chat under a folded chat opens its ancestors, once per request.
  const reveal = useBotsRevealRequest(botSidebarEntryKey(bot))
  const revealWorker = reveal?.target.hostDown ? undefined : reveal?.target.worker
  const revealChatId = reveal?.target.hostDown ? undefined : reveal?.target.chatId
  const revealNonce = reveal?.nonce ?? null
  const setBotChatFold = appStoreActions.setBotChatFold
  const revealWorkerChatId = findRevealWorkerChatId(view.chats, revealWorker)
  const foldedHolder = findFoldedRevealChatId(view.chats, revealWorker)
  const foldedAncestors = useMemo(
    () =>
      findFoldedAncestorChatIds(
        hierarchyRoots,
        revealWorkerChatId ?? revealChatId ?? null,
        foldById
      ),
    [hierarchyRoots, revealWorkerChatId, revealChatId, foldById]
  )
  useEffect(() => {
    if (revealNonce === null) {
      return
    }
    if (foldedHolder) {
      setBotChatFold(bot.hostId, bot.id, foldedHolder, 'open')
    }
    for (const ancestorId of foldedAncestors) {
      setBotChatFold(bot.hostId, bot.id, ancestorId, 'open')
    }
  }, [revealNonce, foldedHolder, foldedAncestors, setBotChatFold, bot.hostId, bot.id])
  const { held, ref: holdRef, handlers: holdHandlers } = useListHold()
  const front = useBotHomeFrontTab(bot.folderWorkspaceId)
  // The older chat whose row (or portaled menu, through React's tree) holds focus, so Hide can take
  // focus first; checked against the chats listed as older now, so a row that lifted out never counts.
  const focusedOlderChat = useRef<string | null>(null)
  const olderChatIds = useRef<ReadonlySet<string>>(new Set())
  const setOlderFocused = useCallback((chatId: string | null) => {
    focusedOlderChat.current = chatId
  }, [])
  const liveLineIds = useMemo(() => botLiveWorkspaceIds(chats, lineLive), [chats, lineLive])
  const revealHeld = useMemo(() => toRevealHeld(reveal), [reveal])
  const { older } = useBotSidebarOlderChats({
    bot,
    entryKey: botSidebarEntryKey(bot),
    views: view.chats,
    readChats: chats,
    workspaces: allWorkspaces,
    workspaceChats,
    workspaceChatsByHost: byHost,
    lineageChildrenByParentIdentity,
    liveLineIds,
    activeLineId: activeLine?.id ?? null,
    reveal: revealHeld,
    front,
    fresh: tree.state === 'ready' && tree.landed && !tree.refreshFailed,
    changes: tree.changes,
    held
  })
  const { recentRoots, olderRoots } = useMemo((): {
    recentRoots: BotSidebarChatHierarchyNode<Worktree>[]
    olderRoots: BotSidebarChatHierarchyNode<Worktree>[]
  } => {
    const olderIds = new Set(older.map((chatView) => chatView.chat.chatId))
    const candidateOlder = hierarchyRoots.filter((node) => hierarchyEveryChatIn(node, olderIds))
    if (candidateOlder.length < OLDER_BOT_CHATS_MIN) {
      return {
        recentRoots: hierarchyRoots,
        olderRoots: []
      }
    }
    const candidateSet = new Set(candidateOlder.map((node) => node.view.chat.chatId))
    return {
      recentRoots: hierarchyRoots.filter((node) => !candidateSet.has(node.view.chat.chatId)),
      olderRoots: candidateOlder
    }
  }, [hierarchyRoots, older])
  const frontRowShown =
    front !== null &&
    (recentRoots.some((node) => hierarchyShowsChat(node, front.entityId, foldById, false)) ||
      (showOlder &&
        olderRoots.some((node) => hierarchyShowsChat(node, front.entityId, foldById, true))))
  // Before paint, so the bot's card and the row never both draw as current.
  useLayoutEffect(() => {
    if (!frontRowShown || !onFrontRowShown) {
      return
    }
    onFrontRowShown(true)
    return () => onFrontRowShown(false)
  }, [frontRowShown, onFrontRowShown])
  useLayoutEffect(() => {
    const ids = new Set(older.map((chatView) => chatView.chat.chatId))
    // A chat that leaves the older list no longer counts as a focused older row, even if it folds again.
    if (focusedOlderChat.current !== null && !ids.has(focusedOlderChat.current)) {
      focusedOlderChat.current = null
    }
    olderChatIds.current = ids
  }, [older])
  // Focus is in one of this list's older rows: its own DOM, or a portal its row opened while it is still
  // listed as older. Another bot's list, an outside input or a lifted row never counts.
  const olderFocused = useCallback((): boolean => {
    const active = document.activeElement
    if (!active || active === document.body) {
      return false
    }
    const owned = [
      ...(holdRef.current?.querySelectorAll('[data-bot-sidebar-older-chat]') ?? [])
    ].some((row) => row.contains(active))
    const chatId = focusedOlderChat.current
    return owned || (chatId !== null && olderChatIds.current.has(chatId))
  }, [holdRef])
  // The toggle unmounting while it had focus (fewer than two left to fold) hands focus to the last chat
  // row; focus anywhere else is left alone.
  const toggleLeftWithFocus = useRef(false)
  const markToggleLeftWithFocus = useCallback(() => {
    toggleLeftWithFocus.current = true
  }, [])
  useLayoutEffect(() => {
    if (!toggleLeftWithFocus.current) {
      return
    }
    toggleLeftWithFocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) {
      const rows = [
        ...(holdRef.current?.querySelectorAll<HTMLElement>('[data-bot-sidebar-chat]') ?? [])
      ]
      rows.at(-1)?.focus()
    }
  }, [older.length, holdRef])
  const entryKey = botSidebarEntryKey(bot)
  const visibleRootWorkers = useMemo(
    () =>
      onShortcutWorkersChange
        ? [...recentRoots.flatMap((node) => visibleNodeWorkers(node, foldById)), ...view.stray]
        : null,
    [onShortcutWorkersChange, recentRoots, foldById, view.stray]
  )
  useBotExpandedShortcutWorkersReport(
    onShortcutWorkersChange,
    entryKey,
    true,
    visibleRootWorkers,
    lineageChildrenByParentIdentity
  )

  const t = useTranslate()
  const others = useConfirmedBotOthersWorkScope(bot)
  const down = useBotHostDown(bot.hostId)
  const workerLines = useBotWorkerLines(view.notes, tree.workspaceTasks, hostId)
  const drag = useBotChatHierarchyDrag(bot, chats)

  const chatRow = (
    node: BotSidebarChatHierarchyNode<Worktree>,
    folded: boolean
  ): React.JSX.Element => (
    <BotSidebarChat
      key={node.view.chat.chatId}
      bot={bot}
      node={node}
      allChats={chats}
      foldById={foldById}
      folded={folded}
      frontEntityId={front?.entityId ?? null}
      onOlderFocus={setOlderFocused}
      workerLines={workerLines}
      others={down ? null : others}
      lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
      drag={drag}
      onStep={onStep}
      onOpen={onOpen}
    />
  )
  // One keyed list, toggle included, so a chat moving between recent and older keeps its row (focus,
  // open menu) instead of mounting again under another parent.
  const rows = [
    ...recentRoots.map((node) => chatRow(node, false)),
    ...(olderRoots.length > 0
      ? [
          <BotSidebarOlderToggle
            key={OLDER_TOGGLE_KEY}
            count={olderRoots.length}
            open={showOlder}
            onToggle={onToggleOlder}
            onRemovedWithFocus={markToggleLeftWithFocus}
            olderFocused={olderFocused}
          />
        ]
      : []),
    ...(olderRoots.length > 0 && showOlder ? olderRoots.map((node) => chatRow(node, true)) : [])
  ]

  if (rows.length === 0 && view.stray.length === 0) {
    return null
  }

  return (
    // `contents`, so the rows stay the parent's flex children; it only watches the pointer and focus.
    <div ref={holdRef} className="contents" {...holdHandlers}>
      {rows}
      {drag.showTopLevelDropZone ? (
        <div
          data-bot-chat-top-level-drop-zone=""
          data-bot-chat-drop-target={drag.topLevelDropActive ? 'top-level' : undefined}
          className={cn(
            'mt-0.5 flex h-6 items-center gap-1.5 rounded-md border border-dashed px-2 text-2xs transition-colors',
            drag.topLevelDropActive
              ? 'border-primary bg-primary/10 text-foreground'
              : 'border-sidebar-border/80 bg-sidebar-accent/40 text-muted-foreground'
          )}
          onDragOver={drag.onTopLevelDragOver}
          onDragLeave={drag.onTopLevelDragLeave}
          onDrop={drag.onTopLevelDrop}
        >
          <ArrowUpLeft aria-hidden className="size-3 shrink-0" />
          <span className="truncate">
            {t('bots.chats.dropToTopLevel', 'Drop here to move to top level')}
          </span>
        </div>
      ) : null}
      {view.stray.length > 0 ? (
        <div className="-ml-1 flex flex-col gap-1">
          <AttachedWorktreeCards
            roots={view.stray}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            compactLine
            lineOwnerHostId={bot.hostId}
            {...workerLines}
            onOpen={onOpen}
          />
        </div>
      ) : null}
    </div>
  )
}
