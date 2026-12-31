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
import { useStoredFolders } from '../../folders/bot-folder-storage'
import {
  botChatFolderKey,
  setBotChatFolderFolded,
  splitFiledBotChats
} from '../../folders/bot-chat-folders'
import { BotChatFolderProvider } from '../../folders/BotChatFolderProvider'
import { BotChatFolderRow } from '../../folders/BotChatFolderRow'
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
  useBotsRevealHold,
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

const isHomeView = ({ chat }: BotSidebarChatView<Worktree>): boolean => chat.origin === 'home'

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
  const { chats, workspaceChats, workspaceChatsByHost: byHost } = tree
  const folderKey = botChatFolderKey(bot)
  const layout = useStoredFolders(folderKey)
  const { folders } = layout
  const folderOf = useMemo(
    () => new Map(folders.flatMap((folder) => folder.keys.map((id) => [id, folder] as const))),
    [folders]
  )
  const listed = useMemo(
    () => botSidebarListedChats(chats, ownChats, folderOf),
    [chats, ownChats, folderOf]
  )
  // Only this bot's chats' folds, so a fold anywhere else re-renders nothing here.
  // Only the chats it lists, keyed once per chat list, not on every store write the selector runs for.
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
      // A folded folder draws none of its chats, so none has lines on screen.
      foldOf: (chatId) => (folderOf.get(chatId)?.folded ? 'folded' : foldById.get(chatId)),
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
    folderOf,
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
  const holdReveal = useBotsRevealHold()
  const revealFolder = folderOf.get(foldedHolder ?? reveal?.target.chatId ?? '')
  const foldedRevealFolder = revealFolder?.folded ? revealFolder.id : null
  useEffect(() => {
    if (revealNonce !== null && foldedRevealFolder) {
      holdReveal(revealNonce, setBotChatFolderFolded(folderKey, foldedRevealFolder, false))
    }
  }, [revealNonce, foldedRevealFolder, folderKey, holdReveal])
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
  // A chat its owner filed never folds as older.
  const { filed, loose } = useMemo(
    () => splitFiledBotChats(view.chats, folders),
    [view.chats, folders]
  )
  const { recent: looseRecent, older } = useBotSidebarOlderChats({
    bot,
    entryKey: botSidebarEntryKey(bot),
    views: loose,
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
  // Home Chat, then the folders, then the rest.
  const homes = useMemo(() => looseRecent.filter(isHomeView), [looseRecent])
  const rest = useMemo(() => looseRecent.filter((each) => !isHomeView(each)), [looseRecent])
  const recent = useMemo(
    () => [
      ...homes,
      ...filed.flatMap(({ folder, views }) => (folder.folded ? [] : views)),
      ...rest
    ],
    [homes, filed, rest]
  )
  const frontRowShown =
    front !== null &&
    (showOlder ? [...recent, ...older] : recent).some(({ chat }) => chat.chatId === front.entityId)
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
    folded: boolean,
    filed = false
  ): React.JSX.Element => (
    <BotSidebarChat
      key={chatView.chat.chatId}
      bot={bot}
      // Listed under "Hide older", a chat is its row alone: its workspace cards (and their reads) stay
      // unmounted until it is opened or lifts back up.
      view={folded ? olderRowView(chatView) : chatView}
      folded={folded}
      filed={filed}
      // The list's one front-tab read marks the current row, so no row subscribes to the tabs itself.
      active={front?.entityId === chatView.chat.chatId}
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
  const rows = [
    ...homes.map((chatView) => chatRow(chatView, false)),
    ...filed.flatMap(({ folder, views }) => [
      <BotChatFolderRow
        key={`folder:${folder.id}`}
        bot={bot}
        folder={folder}
        views={views}
        others={down ? null : others}
        onToggle={() => void setBotChatFolderFolded(folderKey, folder.id, !folder.folded)}
      />,
      ...(folder.folded ? [] : views.map((chatView) => chatRow(chatView, false, true)))
    ]),
    ...rest.map((chatView) => chatRow(chatView, false)),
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
      <BotChatFolderProvider storageKey={folderKey} layout={layout}>
        {rows}
      </BotChatFolderProvider>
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
  folded,
  filed,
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
  /** Listed inside a chat folder. */
  filed: boolean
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
      className={cn('flex flex-col gap-1', filed && 'pl-3')}
      data-bot-sidebar-older-chat={folded ? '' : undefined}
      onFocus={folded ? () => onOlderFocus(chat.chatId) : undefined}
      onBlur={folded ? () => onOlderFocus(null) : undefined}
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
