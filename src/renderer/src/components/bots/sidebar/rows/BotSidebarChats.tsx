import { TaskContext, StatusIcon } from './TaskNavigation'
import { isFront, type Thread } from './chat-navigation'
import { ThreadRows, visibleChats } from './ThreadRows'
import { ArrowUpRight } from 'lucide-react'
import { useBotHostDown } from '@/lib/bot-host-views'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useShallow } from '@/store/shallow'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import { botChatFoldKey } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotRowLineChat } from '#shared/bots/sidebar/bot-row-line'
import {
  botLiveWorkspaceIds,
  botSidebarListedChats,
  type BotLineLive
} from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import { buildBotSidebarTree, type BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import type { Worktree } from '#shared/worktree/types'
import { useBotWorkerLines, type BotWorkerLines } from '../../work/use-bot-worker-lines'
import { BotChatStatusSlot } from '../../chats/BotChatOriginIcon'
import { BotWorkerPaging } from '../../work/BotWorkerPaging'
import { useBotChatPress } from '../../chat-tree/BotChatRowControls'
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import type { BotOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import { useBotChatAsks } from '../../chats/use-bot-chat-asks'
import { BotNeedsYouBadge } from '../../needs-you/BotNeedsYouBadge'
import { BOT_ROW_END_CLASS_NAME, BotRowText } from './BotRowText'
import type { BotChatTree } from '../../chat-tree/use-bot-chat-tree'
import {
  BotChatContextMenu,
  BotChatMoreButton,
  botChatHasMenu
} from '../../chat-tree/BotChatRowMenu'
import { openBotSession, openWorkspaceChatRow } from '../../chats/bot-session-open'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import {
  findFoldedRevealChatId,
  toRevealHeld,
  useBotsRevealRequest
} from '../bots-sidebar-reveal-context'
import { BotSidebarOlderToggle, olderRowView } from '../BotSidebarOlderChats'
import {
  useBotHomeFrontTab,
  useBotSidebarOlderChats,
  useListHold
} from '../use-bot-sidebar-older-chats'
import {
  useBotExpandedShortcutWorkersReport,
  type BotWindowEntryWorkersHandler
} from '../../hosts/bot-window-scope'
import { appStoreActions } from '@/store/actions'

/** Not a chat id: chat ids are session ids. */
const OLDER_TOGGLE_KEY = '\u0000older-toggle'

/** The bot's listed chats in the panel's order, each with the workspaces its workers have, nested by
 *  indent; settled ones a day old fold under one "Show N older" link. */
export function BotSidebarChats({
  bot,
  tree,
  ownChats,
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
  ownChats?: readonly BotRowLineChat[]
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
  const nav = React.useContext(TaskContext)
  const { chats, workspaceChats, workspaceChatsByHost: byHost } = tree
  // Only this bot's chats' folds, so a fold anywhere else re-renders nothing here.
  // Only the chats it lists, keyed once per chat list, not on every store write the selector runs for.
  const listed = useMemo(
    () => (nav ? chats.filter((c) => !c.closed) : botSidebarListedChats(chats, ownChats)),
    [chats, ownChats, nav]
  )
  const foldKeys = useMemo(
    () => listed.map((chat) => botChatFoldKey(bot.hostId, bot.id, chat.chatId)),
    [listed, bot.hostId, bot.id]
  )
  const folds = useAppStoreFields(
    ['botChatFolds'],
    useShallow((s) => foldKeys.map((key) => s.botChatFolds[key]))
  )
  const { hostId } = bot
  const view = useMemo(() => {
    const foldById = new Map(listed.map((chat, index) => [chat.chatId, folds[index]]))
    return buildBotSidebarTree({
      chats,
      listedChats: listed,
      workspaces,
      workspaceChats,
      workspaceChatsByHost: byHost,
      botHostId: hostId,
      foldOf: (chatId) => foldById.get(chatId) ?? (nav ? 'open' : undefined),
      stepsOf: (chatId) => steps[chatId] ?? 0,
      activeLine,
      lineLive
    })
  }, [
    chats,
    listed,
    nav,
    workspaceChats,
    byHost,
    hostId,
    workspaces,
    folds,
    steps,
    activeLine,
    lineLive
  ])
  // A reveal of a worker line under a folded chat opens that chat, once per request.
  const reveal = useBotsRevealRequest(botSidebarEntryKey(bot))
  const revealWorker = reveal?.target.hostDown ? undefined : reveal?.target.worker
  const revealNonce = reveal?.nonce ?? null
  const setBotChatFold = appStoreActions.setBotChatFold
  const foldedHolder = findFoldedRevealChatId(view.chats, revealWorker)
  useEffect(() => {
    if (revealNonce !== null && foldedHolder) {
      setBotChatFold(bot.hostId, bot.id, foldedHolder, 'open')
    }
  }, [revealNonce, foldedHolder, setBotChatFold, bot.hostId, bot.id])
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
  const { recent, older } = useBotSidebarOlderChats({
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
  const frontRowShown =
    front !== null &&
    (nav ? view.chats : showOlder ? [...recent, ...older] : recent).some(({ chat }) =>
      isFront(chat, front.entityId)
    )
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
        ? [
            ...(nav ? visibleChats(view.chats, nav.nodes, folds) : recent).flatMap((chatView) =>
              chatView.open ? chatView.lines : []
            ),
            ...view.stray
          ]
        : null,
    [onShortcutWorkersChange, recent, view.stray, nav, view.chats, folds]
  )
  useBotExpandedShortcutWorkersReport(
    onShortcutWorkersChange,
    entryKey,
    true,
    visibleRootWorkers,
    lineageChildrenByParentIdentity
  )

  const others = useConfirmedBotOthersWorkScope(bot)
  const down = useBotHostDown(bot.hostId)
  const workerLines = useBotWorkerLines(view.notes, tree.workspaceTasks, hostId)

  const chatRow = (chatView: BotSidebarChatView<Worktree>, folded: boolean): React.JSX.Element => (
    <BotSidebarChat
      key={chatView.chat.chatId}
      bot={bot}
      // Listed under "Hide older", a chat is its row alone: its workspace cards (and their reads) stay
      // unmounted until it is opened or lifts back up.
      view={folded ? olderRowView(chatView) : chatView}
      folded={folded}
      // The list's one front-tab read marks the current row, so no row subscribes to the tabs itself.
      active={isFront(chatView.chat, front?.entityId)}
      onOlderFocus={setOlderFocused}
      workerLines={workerLines}
      others={down ? null : others}
      lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
      onStep={(next) => onStep(chatView.chat.chatId, next)}
      onOpen={onOpen}
    />
  )
  // One keyed list, toggle included, so a chat moving between recent and older keeps its row (focus,
  // open menu) instead of mounting again under another parent.
  const rows = nav
    ? [
        <ThreadRows
          key="threads"
          bot={bot}
          views={view.chats}
          folds={folds}
          front={front?.entityId}
          render={(v) => chatRow(v, false)}
        />
      ]
    : [
        ...recent.map((chatView) => chatRow(chatView, false)),
        ...(older.length > 0
          ? [
              <BotSidebarOlderToggle
                key={OLDER_TOGGLE_KEY}
                count={older.length}
                open={showOlder}
                onToggle={onToggleOlder}
                onRemovedWithFocus={markToggleLeftWithFocus}
                olderFocused={olderFocused}
              />
            ]
          : []),
        ...(older.length > 0 && showOlder ? older.map((chatView) => chatRow(chatView, true)) : [])
      ]

  if (rows.length === 0 && view.stray.length === 0) {
    return null
  }

  return (
    // `contents`, so the rows stay the parent's flex children; it only watches the pointer and focus.
    <div ref={holdRef} className="contents" {...holdHandlers}>
      {rows}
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

function childCount(node: Thread | undefined, lines: readonly Worktree[]) {
  if (!node) {
    return lines.length
  }
  // Preserve the workspace shortcut and the session action, but count the same work only once.
  const separate = lines.filter(
    (line) =>
      !node.workers.some(
        ({ worker }) =>
          worker.worktreeId === line.id &&
          (worker.hostId ?? node.bot.hostId) === (line.hostId ?? node.bot.hostId) &&
          (worker.dispatchId || worker.paneKey || worker.run)
      )
  )
  return (
    node.workers.filter(
      ({ worker }) => !worker.worktreeId || worker.dispatchId || worker.paneKey || worker.run
    ).length +
    node.children.length +
    separate.length
  )
}

function childCountLabel(node: Thread | undefined, lines: readonly Worktree[]) {
  return String(childCount(node, lines)) + (node?.page ? '+' : '')
}

function BotSidebarChat({
  bot,
  view,
  folded,
  active,
  onOlderFocus,
  workerLines,
  others,
  lineageChildrenByParentIdentity,
  onStep,
  onOpen
}: {
  bot: Bot
  view: BotSidebarChatView<Worktree>
  /** Listed under "Hide older". */
  folded: boolean
  /** The chat's tab is the one in front of the bot's home. */
  active: boolean
  /** The row's chat id when focus enters a listed older row (or its menu), null when it leaves. */
  onOlderFocus: (chatId: string | null) => void
  workerLines: BotWorkerLines
  others: BotOthersWorkScope | null
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  onStep: (steps: number) => void
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const nav = React.useContext(TaskContext)
  const { chat, foldable, open, lines, paging, steps } = view
  const node = nav?.nodes.get(chat.chatId)
  const parent = node?.parent ? nav?.nodes.get(node.parent) : undefined
  const source = parent && parent.bot.id !== bot.id ? parent : undefined
  const sourceLabel = source
    ? t('bots.navigation.source', 'Open source chat in {{name}}', { name: source.bot.name })
    : undefined
  const { toggle, highlight } = useBotChatPress(bot, chat.chatId)
  const title = chat.origin === 'home' ? t('bots.chats.home', 'Home Chat') : chat.title
  const { waiting, running, beside, label } = useBotChatAsks(bot, view, title, others)
  // A press only switches to the chat; only the chevron shows or hides its workers. Pressed while
  // its chat is already in front, it flashes that chat's pane so the press visibly lands.
  const pressRow = (event: { detail: number; repeat?: boolean }): void => {
    if (event.detail > 1 || event.repeat) {
      return
    }
    if (active) {
      highlight()
    }
    if (nav) {
      openWorkspaceChatRow(bot, chat)
      return
    }
    if (chat.origin === 'home') {
      void openBotHomeTab(bot)
    } else {
      openBotSession(bot, chat.chatId)
    }
  }

  return (
    <div
      className="flex flex-col gap-1"
      data-bot-sidebar-older-chat={folded ? '' : undefined}
      onFocus={folded ? () => onOlderFocus(chat.chatId) : undefined}
      onBlur={folded ? () => onOlderFocus(null) : undefined}
    >
      <BotChatContextMenu bot={bot} chat={chat} onOpen={() => pressRow({ detail: 1 })}>
        {/* Its label names the slot's kind and state. */}
        <div
          role="button"
          data-bot-sidebar-chat={chat.chatId}
          title={nav ? title : undefined}
          aria-label={label}
          // The chat whose tab is in front reads as the current row, as the open workspace's does.
          aria-current={active ? 'true' : undefined}
          tabIndex={0}
          aria-expanded={foldable ? open : undefined}
          className={cn(
            'group/bot-chat flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md pl-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            BOT_ROW_END_CLASS_NAME.line,
            active ? 'bg-worktree-sidebar-foreground/10' : 'worktree-sidebar-card-hover'
          )}
          onClick={pressRow}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              pressRow(event)
            }
          }}
        >
          {node?.status ? (
            <StatusIcon state={node.status} />
          ) : node?.excluded ? null : (
            <BotChatStatusSlot chat={chat} />
          )}
          {source && (
            <button
              type="button"
              title={sourceLabel}
              aria-label={sourceLabel}
              className="shrink-0 text-muted-foreground hover:text-foreground"
              onKeyDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                if (source.chat.origin === 'home') {
                  void openBotHomeTab(source.bot)
                } else {
                  openWorkspaceChatRow(source.bot, source.chat)
                }
              }}
            >
              <ArrowUpRight className="size-3" />
            </button>
          )}
          <BotRowText
            controlsEnd={nav && foldable ? <span className="size-6" /> : undefined}
            value={
              nav && foldable ? childCountLabel(node, lines) : waiting && !running ? null : beside
            }
            badge={waiting ? <BotNeedsYouBadge count={waiting} /> : null}
            fold={foldable ? { open, name: title, onToggle: () => toggle(open) } : null}
            menu={
              botChatHasMenu(chat) ? (
                <BotChatMoreButton
                  bot={bot}
                  chat={chat}
                  onOpen={() => pressRow({ detail: 1 })}
                  // The line shows it, with the chevron.
                  className={cn('opacity-100', !foldable && '-mr-1.25')}
                />
              ) : null
            }
          >
            <span
              className={cn(
                'min-w-0 truncate text-foreground',
                !nav && (chat.unread || active) && 'font-semibold'
              )}
            >
              {title}
            </span>
          </BotRowText>
        </div>
      </BotChatContextMenu>
      {open && (lines.length || paging || steps > 0) ? (
        <div className="-ml-1 flex flex-col gap-1">
          <AttachedWorktreeCards
            roots={lines}
            lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
            compactLine
            lineOwnerHostId={bot.hostId}
            {...workerLines}
            onOpen={onOpen}
          />
          {paging || steps > 0 ? (
            <BotWorkerPaging lines={lines} paging={paging} steps={steps} onStep={onStep} />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
