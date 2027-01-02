// Activity's Chats on the phone: the desktop's tree, each chat with its workers one level down.
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown, CircleAlert } from 'lucide-react-native'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { ListRow, SectionHeader } from '../../components/list/ListGroup'
import { MovingRows } from '../../components/list/moving-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  CHAT_TREE_CAPS,
  botOwnChatTree,
  chatFoldCounts,
  chatFoldSummary,
  type BotChatTreeChat,
  type BotChatTreeWorker
} from '#shared/bots/chat-tree/bot-chat-tree'
import {
  BOT_CHAT_TREE_FIRST_SHOWN,
  botChatIsOpen,
  botChatListView,
  botChatMoreMatchesNote,
  botChatPlace,
  botChatTreeSlice,
  botChatTreeStepIsPartial,
  nextFinishedStep,
  type BotChatListView,
  type BotChatSearchHit,
  type BotChatTreeShown
} from '#shared/bots/chat-tree/bot-chat-tree-view'
import { setBotChatFold, useBotChatFold } from './bot-chat-fold-store'
import {
  createBotChatSearchHook,
  type BotChatSearchAsk
} from '#shared/bots/chats/use-bot-chat-search'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { ChatBadgedIcon, useMobileBotChatLabel } from './MobileBotChatLeading'
import { MobileBotChatAge } from '../items/MobileBotItemRow'
import { MobileBotChatRunRows, useBotChatRunFolds } from './MobileBotChatRunRows'
import { MobileBotChatMenu } from './MobileBotChatDelete'
import { MobileBotWorkerRow, type TreeBot } from './MobileBotWorkerRow'

const useBotChatSearch = createBotChatSearchHook({ useCallback, useEffect, useMemo, useState })

/** What a chat's row says in place of its line and time: a message of theirs held for its host. */
export type BotChatTreeNote = (
  chat: BotChatTreeChat
) => { line: string; aside: React.ReactNode } | null

export type BotChatTreeActions = {
  openChat: (chat: BotChatTreeChat) => void
  /** False for a chat that can't open now: its row shows disabled, as a worker's that can't. */
  opens?: (chat: BotChatTreeChat) => boolean
  /** Absent where a worker can't be opened: its row only shows. */
  openWorker?: (worker: BotChatTreeWorker) => void
  /** The host is starting or deleting this chat: its row shows so and takes no taps. */
  waits?: (chat: BotChatTreeChat) => boolean
  /** Asks, then deletes the chat; absent where the host can't. */
  deleteChat?: (chat: BotChatTreeChat) => void
}

function useChatLine(bot: TreeBot, chat: BotChatTreeChat, folded: boolean): string {
  const t = useMobileTranslation()
  if (chat.live === 'replying') {
    return chat.waitsOnBackground
      ? t('bots.activity.waitsOnBackground', 'Waiting on its background task')
      : t('bots.chats.replying', 'Replying…')
  }
  const place = botChatPlace(chat)
  if (chat.live === 'needs-you') {
    const waiting = t('bots.chats.waiting', 'Waiting for you')
    return place ? `${place} · ${waiting}` : waiting
  }
  const counts = folded ? chatFoldCounts(chat) : null
  if (counts) {
    return chatFoldSummary(t, counts)
  }
  const preview =
    // Its computer already sends this as plain text.
    chat.preview ??
    (chat.origin === 'home'
      ? t('bots.chats.sayHi', 'Say hi to {{name}}', { name: bot.name })
      : t('bots.chats.noMessages', 'No messages yet'))
  return [
    place,
    chat.homeOf ? null : chat.person?.name,
    chat.closed ? t('bots.chats.closedShort', 'closed') : null,
    preview
  ]
    .filter(Boolean)
    .join(' · ')
}

function StepLink({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.step}>
      <MobileBotTextButton label={label} onPress={onPress} />
    </View>
  )
}

const ChatGroup = memo(function ChatGroup({
  bot,
  hostKey,
  chat,
  matches,
  loadMore,
  actions,
  note,
  underNewerRun
}: {
  bot: TreeBot
  hostKey: string
  chat: BotChatTreeChat
  matches: ReadonlySet<string> | null
  loadMore: (chatId: string) => void
  actions: BotChatTreeActions
  note: ReturnType<BotChatTreeNote>
  /** An older run in its newest run's open fold, whose icon stands for it. */
  underNewerRun: boolean
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const fold = useBotChatFold(hostKey, bot.id, chat.chatId)
  const [shown, setShown] = useState<BotChatTreeShown>(BOT_CHAT_TREE_FIRST_SHOWN)
  const hasWorkers = chat.runningTotal + chat.finishedTotal > 0
  const open = botChatIsOpen(chat, fold, matches !== null)
  const slice = botChatTreeSlice(chat, shown, matches)
  const title =
    chat.origin === 'home'
      ? t('bots.chats.home', 'Home Chat')
      : chat.title || t('bots.chats.untitled', 'New chat')
  const label = useMobileBotChatLabel(chat, title)
  // A terminal run with no workspace has nothing the phone can open.
  const placeless = chat.run !== undefined && !chat.run.worktreeId
  const chatLine = useChatLine(bot, chat, hasWorkers && !open)
  const line = placeless
    ? t(
        'bots.chats.terminalRunDesktopOnly',
        'Terminal run · open it in Automations on the computer'
      )
    : chatLine
  const showEarlier = () => {
    const next = nextFinishedStep(chat, shown.finished)
    if (next.read) {
      loadMore(chat.chatId)
    }
    setShown({ ...shown, finished: next.shown })
  }
  const { openWorker } = actions
  const worker = (each: BotChatTreeWorker) => (
    <MobileBotWorkerRow
      key={each.key}
      bot={bot}
      worker={each}
      onOpen={openWorker && each.worktreeId ? () => openWorker(each) : undefined}
    />
  )
  const opens = actions.opens?.(chat) ?? true
  const unopenable = placeless || (chat.run !== undefined && !openWorker)
  const waits = actions.waits?.(chat) ?? false
  const openRow = () => openChat(chat, actions)
  return (
    <>
      <MobileBotChatMenu chat={chat} onOpen={openRow} onDelete={actions.deleteChat}>
        {(onLongPress) => (
          <ListRow
            title={title}
            wrapTitle
            titleLines={2}
            subtitle={note?.line ?? (line || undefined)}
            leading={
              underNewerRun ? null : (
                <ChatBadgedIcon
                  origin={chat.origin}
                  live={chat.live}
                  homeOf={chat.homeOf}
                  waitsOnBackground={chat.waitsOnBackground}
                />
              )
            }
            emphasis="content"
            strong={chat.unread}
            accessory={
              <>
                {note?.aside}
                {waits ? (
                  <LoadingSpinner size={14} color={colors.textMuted} />
                ) : !note && chat.lastActiveAt > 0 ? (
                  <MobileBotChatAge at={chat.lastActiveAt} />
                ) : null}
                {chat.unseen ? (
                  <Text style={styles.newTag}>{t('bots.chats.newTag', 'New')}</Text>
                ) : null}
                {hasWorkers && !matches ? (
                  <Pressable
                    hitSlop={14}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                    accessibilityLabel={
                      open
                        ? t('bots.chats.fold', 'Fold {{name}}', { name: title })
                        : t('bots.chats.unfold', 'Unfold {{name}}', { name: title })
                    }
                    onPress={(event) => {
                      event.stopPropagation()
                      setBotChatFold(hostKey, bot.id, chat.chatId, open ? 'folded' : 'open')
                    }}
                    style={({ pressed }) => pressed && pressedStyle}
                  >
                    <DisclosureChevron expanded={open} collapsedDeg={-90} expandedDeg={0}>
                      <ChevronDown size={16} color={colors.textMuted} />
                    </DisclosureChevron>
                  </Pressable>
                ) : null}
              </>
            }
            onPress={unopenable || !opens ? undefined : openRow}
            disabled={!opens}
            busy={waits}
            onLongPress={onLongPress}
            accessibilityLabel={
              chat.unread ? `${label}, ${t('bots.chats.unread', 'Unread')}` : label
            }
          />
        )}
      </MobileBotChatMenu>
      {/* What a search types in or out lands at once. */}
      <MovingRows taps scope={matches ? [...matches].join() : ''}>
        {open ? slice.running.map(worker) : null}
        {open && slice.moreRunning > 0 ? (
          <StepLink
            key="more-running"
            label={
              botChatTreeStepIsPartial(slice.moreRunning)
                ? t('bots.chats.moreRunningStep', 'Show 8 more · {{count}} more running', {
                    count: slice.moreRunning
                  })
                : t('bots.chats.moreRunning', 'Show {{count}} more running', {
                    count: slice.moreRunning
                  })
            }
            onPress={() => setShown({ ...shown, running: shown.running + CHAT_TREE_CAPS.step })}
          />
        ) : null}
        {open ? slice.finished.map(worker) : null}
        {open && slice.earlier > 0 ? (
          <StepLink
            key="earlier"
            label={
              botChatTreeStepIsPartial(slice.earlier)
                ? t('bots.chats.earlierStep', 'Show 8 more · {{count}} earlier', {
                    count: slice.earlier
                  })
                : t('bots.chats.earlier', 'Show {{count}} earlier', { count: slice.earlier })
            }
            onPress={showEarlier}
          />
        ) : null}
        {open && slice.stepped ? (
          <StepLink
            key="fewer"
            label={t('bots.chats.showFewer', 'Show fewer')}
            onPress={() => setShown(BOT_CHAT_TREE_FIRST_SHOWN)}
          />
        ) : null}
      </MovingRows>
    </>
  )
})

/** A chat opens as the desktop's do; a terminal run has no chat, so its terminal opens, as a worker's does. */
function openChat(chat: BotChatTreeChat, actions: BotChatTreeActions) {
  const { run } = chat
  if (!run) {
    actions.openChat(chat)
  } else if (run.worktreeId) {
    actions.openWorker?.({
      key: chat.chatId,
      title: chat.title,
      state: chat.live === 'idle' ? 'done' : 'running',
      startedAt: chat.lastActiveAt,
      worktreeId: run.worktreeId,
      ...(run.paneKey ? { paneKey: run.paneKey } : {})
    })
  }
}

/** The bot's own chats, as the tree lists them: a group room session's row stays out, its workers
 *  under Home Chat, as on the desktop. */
export function botOwnChats(chats: readonly BotChatTreeChat[]): BotChatTreeChat[] {
  return botOwnChatTree({ chats: [...chats], workspaceChats: {} }).chats
}

/** Whether the bot's own chats are more than Home alone, so a search has something to find. */
export function botChatTreeSearchable(ownChats: readonly BotChatTreeChat[]): boolean {
  const [first] = ownChats
  return (
    !!first &&
    (ownChats.length > 1 || first.origin !== 'home' || first.runningTotal + first.finishedTotal > 0)
  )
}

/** The bot's chats, Home first, each opening as the desktop's do; the panel's bottom bar searches them. */
export function MobileBotChatTree({
  bot,
  hostKey,
  chats,
  loadMore,
  search,
  query,
  onClearSearch,
  actions,
  heading,
  note
}: {
  bot: TreeBot
  /** The phone's key for the bot's host; folds are kept under it. */
  hostKey: string
  /** The bot's own chats (`botOwnChats`), in tree order. */
  chats: readonly BotChatTreeChat[]
  loadMore: (chatId: string) => void
  /** Asks the bot's host to search every chat and worker. */
  search: BotChatSearchAsk
  /** The panel's search bar's text. */
  query: string
  onClearSearch?: () => void
  actions: BotChatTreeActions
  /** In place of Chats and its count, with no search: a list of only someone's own chats. */
  heading?: string
  note?: BotChatTreeNote
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [steps, setSteps] = useState(0)
  const [closedSteps, setClosedSteps] = useState<number | null>(null)
  const openFolds = useBotChatRunFolds()
  const closedFolds = useBotChatRunFolds()
  // Search includes closed chats even while their section is collapsed.
  const searchState = useBotChatSearch(search, chats, query)
  const { open, closed } = useMemo(() => {
    // The shared agent's "Your chats" is one list, including unsent messages.
    if (heading) {
      return { open: chats, closed: [] }
    }
    return {
      open: chats.filter((chat) => !chat.closed),
      closed: chats.filter((chat) => chat.closed)
    }
  }, [chats, heading])
  const view = useMemo(() => {
    const held = (chat: BotChatTreeChat) => Boolean(note?.(chat))
    return botChatListView(open, { steps, query, search: searchState, held })
  }, [open, steps, query, searchState, note])
  const closedView = useMemo(
    () =>
      closedSteps === null || searchState || !closed.length
        ? null
        : botChatListView(closed, { steps: closedSteps, query: '', search: null }),
    [closed, closedSteps, searchState]
  )
  const closedLabel = t('bots.items.link.closed', 'Closed')
  const row = ({ chat, matches }: BotChatSearchHit, underNewerRun: boolean) => (
    <ChatGroup
      key={chat.chatId}
      bot={bot}
      hostKey={hostKey}
      chat={chat}
      matches={matches}
      loadMore={loadMore}
      actions={actions}
      note={note?.(chat) ?? null}
      underNewerRun={underNewerRun}
    />
  )
  // Keep the first render small, then advance four eight-row steps per tap in the Chats tab.
  const pageSteps = heading ? 1 : 4
  function pageLinks(page: BotChatListView, current: number, change: (next: number) => void) {
    if (!page.older && !current) {
      return null
    }
    return (
      <View style={styles.links}>
        {page.older > 0 ? (
          <MobileBotTextButton
            label={
              page.older <= pageSteps * CHAT_TREE_CAPS.step || page.lastStep
                ? t('bots.chats.older', 'Show {{count}} older', { count: page.older })
                : heading
                  ? t('bots.chats.olderStep', 'Show 8 more · {{count}} older', {
                      count: page.older
                    })
                  : t('bots.items.view.showMore', 'Show more')
            }
            onPress={() => change(current + pageSteps)}
          />
        ) : null}
        {current > 0 ? (
          <MobileBotTextButton
            label={t('bots.chats.showFewer', 'Show fewer')}
            onPress={() => change(0)}
          />
        ) : null}
      </View>
    )
  }
  if (searchState && !view.found.length) {
    if (view.noMatch) {
      return (
        <MobileNoMatchState
          message={t('bots.chats.noResults', 'Try a different chat or worker name.')}
          onClear={onClearSearch}
        />
      )
    }
    if (view.searchFailed) {
      return (
        <MobileStateView
          icon={CircleAlert}
          title={t('bots.chats.searchFailedTitle', 'Couldn’t search chats')}
          action={{ label: t('bots.chats.searchRetry', 'Try again'), onPress: searchState.retry }}
        />
      )
    }
    return (
      <MobileStateView loading title={t('bots.chats.searching', 'Searching chats and workers…')} />
    )
  }
  return (
    <View>
      <SectionHeader
        title={heading ?? t('bots.chats.title', 'Chats')}
        count={
          heading || searchState?.pending
            ? undefined
            : searchState
              ? view.found.length + view.moreMatches
              : open.length
        }
      />
      <MobileBotChatRunRows hits={view.found} folds={openFolds} renderHit={row} />
      {!searchState?.pending && view.moreMatches > 0 ? (
        <Text style={styles.note}>{botChatMoreMatchesNote(t, view.moreMatches)}</Text>
      ) : null}
      {!searchState && !botChatTreeSearchable(chats) ? (
        <Text style={styles.note}>
          {t(
            'bots.chats.empty',
            'Side chats, Slack and Linear threads and automation runs show up here, each with the workers it starts.'
          )}
        </Text>
      ) : null}
      {!searchState ? pageLinks(view, steps, setSteps) : null}
      {!searchState && closed.length > 0 ? (
        <SectionHeader
          title={closedLabel}
          count={closed.length}
          accessibilityLabel={`${closedLabel} ${closed.length}`}
          expanded={closedSteps !== null}
          onToggle={() => setClosedSteps(closedSteps === null ? 0 : null)}
        />
      ) : null}
      {closedView && closedSteps !== null ? (
        <>
          <MobileBotChatRunRows hits={closedView.found} folds={closedFolds} renderHit={row} />
          {pageLinks(closedView, closedSteps, setClosedSteps)}
        </>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  step: { paddingLeft: spacing.xl + spacing.md, paddingVertical: 2 },
  note: {
    fontSize: 12,
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  },
  newTag: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.textPrimary,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 4,
    paddingHorizontal: 4,
    marginLeft: 6
  },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, paddingTop: spacing.xs }
}))
