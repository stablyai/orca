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
import { splitHiddenBotSidebarChats } from '#shared/bots/chats/bot-hidden-chats'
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
import { openBotSession } from '../../chats/bot-session-open'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import {
  findFoldedRevealChatId,
  toRevealHeld,
  useBotsRevealRequest
} from '../bots-sidebar-reveal-context'
import { BotSidebarOlderToggle, olderRowView } from '../BotSidebarOlderChats'
import { BotSidebarHiddenToggle, useSidebarShelfFocus } from '../BotSidebarHiddenChats'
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
const HIDDEN_TOGGLE_KEY = '\u0000hidden-toggle'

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
  showHidden,
  onToggleHidden,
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
  showHidden: boolean
  onToggleHidden: () => void
  onOpen: () => void
  /** Whether one of the rows drawn here is the chat in front. */
  onFrontRowShown?: (shown: boolean) => void
  onShortcutWorkersChange?: BotWindowEntryWorkersHandler
}): React.JSX.Element | null {
  const { chats, workspaceChats, workspaceChatsByHost: byHost } = tree
  // Only this bot's chats' folds, so a fold anywhere else re-renders nothing here.
  // Only the chats it lists, keyed once per chat list, not on every store write the selector runs for.
  const listed = useMemo(() => botSidebarListedChats(chats, ownChats), [chats, ownChats])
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
      foldOf: (chatId) => foldById.get(chatId),
      stepsOf: (chatId) => steps[chatId] ?? 0,
      activeLine,
      lineLive
    })
  }, [
    chats,
    listed,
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
  const { visible: visibleViews, hidden } = useMemo(
    () => splitHiddenBotSidebarChats(view.chats),
    [view.chats]
  )
  const liveLineIds = useMemo(() => botLiveWorkspaceIds(chats, lineLive), [chats, lineLive])
  const revealHeld = useMemo(() => toRevealHeld(reveal), [reveal])
  const { recent, older } = useBotSidebarOlderChats({
    bot,
    entryKey: botSidebarEntryKey(bot),
    views: visibleViews,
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
  const { setFocused: setOlderFocused, isFocused: olderFocused } = useSidebarShelfFocus(
    older,
    'data-bot-sidebar-older-chat',
    holdRef
  )
  const { setFocused: setHiddenFocused, isFocused: hiddenFocused } = useSidebarShelfFocus(
    hidden,
    'data-bot-sidebar-hidden-chat',
    holdRef
  )
  const frontRowShown =
    front !== null &&
    [...recent, ...(showOlder ? older : []), ...(showHidden ? hidden : [])].some(
      ({ chat }) => chat.chatId === front.entityId
    )
  // Before paint, so the bot's card and the row never both draw as current.
  useLayoutEffect(() => {
    if (!frontRowShown || !onFrontRowShown) {
      return
    }
    onFrontRowShown(true)
    return () => onFrontRowShown(false)
  }, [frontRowShown, onFrontRowShown])
  // The toggle unmounting while it had focus hands focus to the last chat row.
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
  }, [older.length, hidden.length, holdRef])
  const entryKey = botSidebarEntryKey(bot)
  const visibleRootWorkers = useMemo(
    () =>
      onShortcutWorkersChange
        ? [...recent.flatMap((chatView) => (chatView.open ? chatView.lines : [])), ...view.stray]
        : null,
    [onShortcutWorkersChange, recent, view.stray]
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

  const chatRow = (
    chatView: BotSidebarChatView<Worktree>,
    shelf: 'recent' | 'older' | 'hidden'
  ): React.JSX.Element => (
    <BotSidebarChat
      key={chatView.chat.chatId}
      bot={bot}
      // Listed under "Hide older" or "Hidden", a chat is its row alone: its workspace cards stay
      // unmounted until it is opened or lifts back up.
      view={shelf !== 'recent' ? olderRowView(chatView) : chatView}
      shelf={shelf}
      // The list's one front-tab read marks the current row, so no row subscribes to the tabs itself.
      active={front?.entityId === chatView.chat.chatId}
      onShelfFocus={
        shelf === 'older' ? setOlderFocused : shelf === 'hidden' ? setHiddenFocused : undefined
      }
      workerLines={workerLines}
      others={down ? null : others}
      lineageChildrenByParentIdentity={lineageChildrenByParentIdentity}
      onStep={(next) => onStep(chatView.chat.chatId, next)}
      onOpen={onOpen}
    />
  )
  // One keyed list, toggles included, so a chat moving between recent, older, and hidden keeps its row.
  const rows = [
    ...recent.map((chatView) => chatRow(chatView, 'recent')),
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
    ...(older.length > 0 && showOlder ? older.map((chatView) => chatRow(chatView, 'older')) : []),
    ...(hidden.length > 0
      ? [
          <BotSidebarHiddenToggle
            key={HIDDEN_TOGGLE_KEY}
            count={hidden.length}
            open={showHidden}
            onToggle={onToggleHidden}
            onRemovedWithFocus={markToggleLeftWithFocus}
            hiddenFocused={hiddenFocused}
          />
        ]
      : []),
    ...(hidden.length > 0 && showHidden
      ? hidden.map((chatView) => chatRow(chatView, 'hidden'))
      : [])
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

function BotSidebarChat({
  bot,
  view,
  shelf,
  active,
  onShelfFocus,
  workerLines,
  others,
  lineageChildrenByParentIdentity,
  onStep,
  onOpen
}: {
  bot: Bot
  view: BotSidebarChatView<Worktree>
  /** Which shelf lists the row: recent, older, or hidden. */
  shelf: 'recent' | 'older' | 'hidden'
  /** The chat's tab is the one in front of the bot's home. */
  active: boolean
  /** The row's chat id when focus enters a shelf row (or its menu), null when it leaves. */
  onShelfFocus?: (chatId: string | null) => void
  workerLines: BotWorkerLines
  others: BotOthersWorkScope | null
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  onStep: (steps: number) => void
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { chat, foldable, open, lines, paging, steps } = view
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
    if (chat.origin === 'home') {
      void openBotHomeTab(bot)
    } else {
      openBotSession(bot, chat.chatId)
    }
  }

  return (
    <div
      className="flex flex-col gap-1"
      data-bot-sidebar-older-chat={shelf === 'older' ? '' : undefined}
      data-bot-sidebar-hidden-chat={shelf === 'hidden' ? '' : undefined}
      onFocus={onShelfFocus ? () => onShelfFocus(chat.chatId) : undefined}
      onBlur={onShelfFocus ? () => onShelfFocus(null) : undefined}
    >
      <BotChatContextMenu bot={bot} chat={chat} onOpen={() => pressRow({ detail: 1 })}>
        {/* Its label names the slot's kind and state. */}
        <div
          role="button"
          data-bot-sidebar-chat={chat.chatId}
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
          <BotChatStatusSlot chat={chat} />
          <BotRowText
            value={waiting && !running ? null : beside}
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
                (chat.unread || active) && 'font-semibold'
              )}
            >
              {title}
            </span>
          </BotRowText>
        </div>
      </BotChatContextMenu>
      {open ? (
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
