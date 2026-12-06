// Activity's Chats on the phone: the desktop's tree, each chat with its workers one level down.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import {
  useChatWorktreeLines,
  chatWorktreeIdsByChat,
  type ChatWorktreeLine
} from './use-chat-worktree-lines'
import { MobileBotChatWorktreeRow } from './MobileBotChatWorktreeRow'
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
  /** Opens a workspace the chat runs in; absent where the host page can't route there. */
  openWorktree?: (worktreeId: string) => void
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
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.step}>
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
  note,
  worktreeIds,
  worktreeLines
}: {
  bot: TreeBot
  hostKey: string
  chat: BotChatTreeChat
  matches: ReadonlySet<string> | null
  loadMore: (chatId: string) => void
  actions: BotChatTreeActions
  note: ReturnType<BotChatTreeNote>
  /** The workspaces the host grouped under this chat, with their reads' lines. */
  worktreeIds: readonly string[]
  worktreeLines: ReadonlyMap<string, ChatWorktreeLine>
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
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
            onLongPress={onLongPress}
            accessibilityLabel={
              chat.unread ? `${label}, ${t('bots.chats.unread', 'Unread')}` : label
            }
          />
        )}
      </MobileBotChatMenu>
      {open && worktreeIds.length > 0
        ? worktreeIds.map((worktreeId) => (
            <MobileBotChatWorktreeRow
              key={worktreeId}
              line={worktreeLines.get(worktreeId)}
              onPress={actions.openWorktree ? () => actions.openWorktree!(worktreeId) : undefined}
            />
          ))
        : null}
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
  note,
  workspaceChats,
  client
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
  /** Every workspace under the bot, by the chat it sits under, from the tree's read. */
  workspaceChats?: Readonly<Record<string, string>>
  /** The host the tree was read from, for a workspace line's own record. */
  client?: RpcClient | null
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [steps, setSteps] = useState(0)
  const searchState = useBotChatSearch(search, chats, query)
  const view = botChatListView(chats, { steps, query, search: searchState })
  // Which chat each grouped workspace belongs to, then one read per id for its name and branch.
  const linesByChat = useMemo(
    () => (workspaceChats ? chatWorktreeIdsByChat(workspaceChats) : null),
    [workspaceChats]
  )
  const allWorktreeIds = useMemo(
    () => (linesByChat ? [...new Set([...linesByChat.values()].flat())] : []),
    [linesByChat]
  )
  const worktreeLines = useChatWorktreeLines(client ?? null, allWorktreeIds)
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
      worktreeIds={linesByChat?.get(chat.chatId) ?? []}
      worktreeLines={worktreeLines}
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
        <Text style={styles.note}>
          {t(
            'bots.chats.empty',
            'Side chats, Slack and Linear threads and automation runs show up here, each with the workers it starts.'
          )}
        </Text>
      ) : null}
      {view.older > 0 || steps > 0 ? (
        <View style={styles.links}>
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
