// Activity's Chats on the phone: the desktop's tree, each chat with its workers one level down.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { StatusBadge } from '../ui/components/Badge'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { Pressable, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import {
  CHAT_TREE_CAPS,
  botOwnChatTree,
  chatFoldCounts,
  chatFoldSummary,
  type BotChatTreeChat,
  type BotChatTreeWorker
} from '../../../src/shared/bots/bot-chat-tree'
import {
  BOT_CHAT_TREE_FIRST_SHOWN,
  botChatIsOpen,
  botChatListView,
  botChatPlace,
  botChatTreeSlice,
  botChatTreeStepIsPartial,
  nextFinishedStep,
  type BotChatSearchHit,
  type BotChatTreeShown
} from '../../../src/shared/bots/bot-chat-tree-view'
import { setBotChatFold, useBotChatFold } from './bot-chat-fold-store'
import {
  createBotChatSearchHook,
  type BotChatSearchAsk
} from '../../../src/shared/bots/use-bot-chat-search'
import { MobileBotTextButton } from './MobileBotTextButton'
import { ChatBadgedIcon, useMobileBotChatLabel } from './MobileBotChatLeading'
import { MobileBotRowAge } from './items/MobileBotItemRow'
import { MobileBotChatSearchNotes } from './MobileBotChatSearchNotes'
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
  openWorker: (worker: BotChatTreeWorker) => void
  /** Asks, then deletes the chat; absent where the host can't. */
  deleteChat?: (chat: BotChatTreeChat) => void
}

function useChatLine(bot: TreeBot, chat: BotChatTreeChat, folded: boolean): string {
  const t = useMobileTranslation()
  if (chat.live === 'replying') {
    return t('bots.chats.replying', 'Replying…')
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
  return (
    <View className="py-0.5 pl-9">
      <MobileBotTextButton label={label} onPress={onPress} />
    </View>
  )
}

function ChatGroup({
  bot,
  hostKey,
  chat,
  matches,
  loadMore,
  actions,
  note
}: {
  bot: TreeBot
  hostKey: string
  chat: BotChatTreeChat
  matches: ReadonlySet<string> | null
  loadMore: (chatId: string) => void
  actions: BotChatTreeActions
  note: ReturnType<BotChatTreeNote>
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const fold = useBotChatFold(hostKey, bot.id, chat.chatId)
  const [shown, setShown] = useState<BotChatTreeShown>(BOT_CHAT_TREE_FIRST_SHOWN)
  const hasWorkers = chat.runningTotal + chat.finishedTotal > 0
  const open = botChatIsOpen(chat, fold, matches !== null)
  const slice = botChatTreeSlice(chat, shown, matches)
  const now = useNow(60_000, chat.lastActiveAt > 0)
  const title =
    chat.origin === 'home'
      ? t('bots.chats.home', 'Home Chat')
      : chat.title || t('bots.chats.untitled', 'New chat')
  const label = useMobileBotChatLabel(chat, title)
  // A terminal run with no workspace has nothing the phone can open.
  const unopenable = chat.run !== undefined && !chat.run.worktreeId
  const chatLine = useChatLine(bot, chat, hasWorkers && !open)
  const line = unopenable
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
  const worker = (each: BotChatTreeWorker) => (
    <MobileBotWorkerRow
      key={each.key}
      bot={bot}
      worker={each}
      onOpen={each.worktreeId ? () => actions.openWorker(each) : undefined}
    />
  )
  const opens = actions.opens?.(chat) ?? true
  const openRow = () => openChat(chat, actions)
  return (
    <>
      <MobileBotChatMenu chat={chat} onOpen={openRow} onDelete={actions.deleteChat}>
        {(onLongPress) => (
          <ListRow
            title={title}
            subtitle={note?.line ?? (line || undefined)}
            leading={<ChatBadgedIcon chat={chat} />}
            emphasis="content"
            strong={chat.unread}
            accessory={
              <>
                {note?.aside}
                {!note && chat.lastActiveAt > 0 ? (
                  <MobileBotRowAge at={chat.lastActiveAt} now={now} />
                ) : null}
                {chat.unseen ? (
                  <StatusBadge label={t('bots.chats.newTag', 'New')} tone="brand" />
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
                  >
                    <DisclosureChevron expanded={open} collapsedDeg={-90} expandedDeg={0}>
                      <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
                    </DisclosureChevron>
                  </Pressable>
                ) : null}
              </>
            }
            onPress={unopenable || !opens ? undefined : openRow}
            disabled={!opens}
            onLongPress={onLongPress}
            accessibilityLabel={
              chat.unread ? `${label}, ${t('bots.chats.unread', 'Unread')}` : label
            }
          />
        )}
      </MobileBotChatMenu>
      {open ? slice.running.map(worker) : null}
      {open && slice.moreRunning > 0 ? (
        <StepLink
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
          label={t('bots.chats.showFewer', 'Show fewer')}
          onPress={() => setShown(BOT_CHAT_TREE_FIRST_SHOWN)}
        />
      ) : null}
    </>
  )
}

/** A chat opens as the desktop's do; a terminal run has no chat, so its terminal opens, as a worker's does. */
function openChat(chat: BotChatTreeChat, actions: BotChatTreeActions) {
  const { run } = chat
  if (!run) {
    actions.openChat(chat)
  } else if (run.worktreeId) {
    actions.openWorker({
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
  return !botChatListView(ownChats, { steps: 0, query: '', search: null }).onlyHome
}

/** The bot's chats, Home first, each opening as the desktop's do; the panel's bottom bar searches them. */
export function MobileBotChatTree({
  bot,
  hostKey,
  chats,
  loadMore,
  search,
  query,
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
  actions: BotChatTreeActions
  /** In place of Chats and its count, with no search: a list of only someone's own chats. */
  heading?: string
  note?: BotChatTreeNote
}) {
  const t = useMobileTranslation()
  const [steps, setSteps] = useState(0)
  const searchState = useBotChatSearch(search, chats, query)
  const view = botChatListView(chats, { steps, query, search: searchState })
  const group = ({ chat, matches }: BotChatSearchHit) => (
    <ChatGroup
      key={chat.chatId}
      bot={bot}
      hostKey={hostKey}
      chat={chat}
      matches={matches}
      loadMore={loadMore}
      actions={actions}
      note={note?.(chat) ?? null}
    />
  )
  return (
    <View>
      <SectionHeader
        title={heading ?? t('bots.chats.title', 'Chats')}
        count={heading ? undefined : chats.length}
      />
      {view.found.length > 0 ? <ListGroup>{view.found.map(group)}</ListGroup> : null}
      <MobileBotChatSearchNotes view={view} retry={searchState?.retry} />
      {view.onlyHome ? (
        <Text variant="caption" tone="muted" className="px-4 pt-2">
          {t(
            'bots.chats.empty',
            'Side chats, Slack and Linear threads and automation runs show up here, each with the workers it starts.'
          )}
        </Text>
      ) : null}
      {view.older > 0 || steps > 0 ? (
        <View className="flex-row flex-wrap gap-1 pt-1">
          {view.older > 0 ? (
            <MobileBotTextButton
              label={
                botChatTreeStepIsPartial(view.older)
                  ? t('bots.chats.olderStep', 'Show 8 more · {{count}} older', {
                      count: view.older
                    })
                  : t('bots.chats.older', 'Show {{count}} older', { count: view.older })
              }
              onPress={() => setSteps(steps + 1)}
            />
          ) : null}
          {steps > 0 ? (
            <MobileBotTextButton
              label={t('bots.chats.showFewer', 'Show fewer')}
              onPress={() => setSteps(0)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
