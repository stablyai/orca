// The bot's Items page: the desktop's right panel as a page over the bot's session (or docked beside it),
// on a host that serves items to phones. Tabs Items · Chats · Files, Items first; the gear pushes the bot's
// settings, and an item, an access request or an automation opens as a page pushed over it, with Back
// returning one page at a time. Its toast sits just above the bottom, or above an item page's comment box.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  BOT_ITEM_NO_FILTER,
  botItemStaleDays,
  type BotItemFilter
} from '../../../../src/shared/bots/bot-item-groups'
import { usePhonePanelNeedsYouAsks } from '../items/phone-needs-you-asks'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { OptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { BottomDrawerModalHost } from '../../components/bottom-drawer/bottom-drawer-modal-host'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { MobileFileExplorerPanel } from '../../files/explorer/MobileFileExplorerPanel'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  type BotPanelOpen,
  isDirectBotPanelOpen,
  useBotItemsPageLanding,
  useBotPanelPager
} from '../items/use-bot-items-page-landing'
import { useMobileSessionKeyboardLift } from '../../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileGroupRoomTarget } from '../../session/native-chat/agent-session/mobile-group-member-room'
import { MobileBotChatsTab, homeChatAction } from './MobileBotChatsTab'
import { MobileBotSettingsTab } from '../settings/MobileBotSettingsTab'
import { useNavBarScrollDivider } from '../../components/nav-bar/NavBar'
import { SheetPageScroll } from '../../components/nav-bar/sheet-page-scroll'
import { MobileBotUpNext } from '../automations/MobileBotUpNext'
import { botAgentLabel } from '../core/mobile-bot-sheet-copy'
import type { BotChatTreeActions } from '../chat-tree/MobileBotChatTree'
import { useBotAccessRequests } from '../access/use-bot-access-requests'
import { useBotUpNext } from '../automations/use-bot-up-next'
import type { RouteBot } from './use-route-bot'
import { usePhoneBotChatTree } from '../chat-tree/use-phone-bot-chat-tree'
import { useBotItemsSeenAtOpen } from '../items/use-bot-items-seen-at-open'
import type { BotItemFileOpener, BotPanelOpenFile } from '../items/bot-item-file-open'
import { MobileBotItemPage } from '../items/MobileBotItemPage'
import { MobileBotItemSheets, type BotItemSheet } from '../items/MobileBotItemSheets'
import { MobileBotItemSelectionBar } from '../items/MobileBotItemRow'
import { MobileBotItemsTab } from '../items/MobileBotItemsTab'
import { useRefreshHint } from '../../query/refresh-hint'
import { MobileBotPanelHeader, type PanelTab } from './MobileBotPanelHeader'
import { useBotItemMoves } from '../items/use-bot-item-moves'
import { usePhoneBotItems } from '../items/use-phone-bot-items'
import { usePhoneBotItemWalk } from '../items/use-phone-bot-item-walk'
import { openBotItemWorker } from '../items/bot-item-worker-open'
import { useBotAccessDecisionPage } from '../access/MobileBotAccessDecision'
import { useBotPanelAutomations } from '../automations/use-bot-panel-automations'
import { useMobileBotChatDelete } from '../chat-tree/MobileBotChatDelete'

export type { BotPanelOpen } from '../items/use-bot-items-page-landing'

type OpenItemChat = (
  item: BotItem,
  chatId: string | undefined,
  from: {
    showToast: ReturnType<typeof useTransientToast>['showToast']
    /** The page moved on before the chat was ready. */
    isCancelled: () => boolean
  }
) => void | Promise<void>

/** An item's chat being readied, while the page it was asked from is still in `front`. */
function useItemChatOpening(
  shown: boolean,
  front: string,
  open: (item: BotItem, chatId: string) => void | Promise<void>
) {
  const [opening, setOpening] = useState<{ uid: string; chatId: string; front: string } | null>(
    null
  )
  const openingNow = shown && opening?.front === front ? opening : null
  const openItemChat = (item: BotItem, chatId = item.chat.id) => {
    if (openingNow?.uid === item.uid && openingNow.chatId === chatId) {
      return
    }
    const opened = open(item, chatId)
    if (opened) {
      const mine = { uid: item.uid, chatId, front }
      setOpening(mine)
      // A newer open has already taken the mark.
      void opened.finally(() => setOpening((now) => (now === mine ? null : now)))
    }
  }
  return { openingNow, openItemChat }
}

export function MobileBotPanel(props: {
  /** What the page opens on. */
  open: BotPanelOpen
  /** Back, or closing the docked column. */
  onClose: () => void
  /** In the session's side column on a wide screen, under the session's own bar. */
  docked: boolean
  /** In front; covered by a page pushed over it, it reads nothing. */
  shown: boolean
  routeBot: RouteBot
  client: RpcClient | null
  /** The host answers: off, writes wait and say so. */
  online: boolean
  /** The computer the bot runs on, for "Studio Mac is offline." */
  hostName: string
  hostId: string
  executionHost?: ExecutionHostId
  worktreeId: string
  /** The phone's key for the bot's host (`hostBotsKey`). */
  hostKey: string
  /** The Needs you count the bot list carries, until the panel reads the items. */
  listNeedsYou: number
  onNewAutomation: (() => void) | null
  /** Drafts a message in the bot's chat (Edit in chat); the panel closes first. */
  onAskInChat: ((draft: string) => void) | null
  /** Opens an automation's runs on the Automations page. */
  onViewRuns: ((automationId: string) => void) | null
  onStartSuggestion: ((ask: string) => void) | null
  treeActions: BotChatTreeActions
  /** Opens the room a group member's chat is answered in, over the page. */
  onOpenRoom: (room: MobileGroupRoomTarget) => void
  /** Opens an item's chat, or another chat of its agent by id, over the page (docked, beside it). */
  onOpenItemChat: OpenItemChat
  /** Opens a file an item links or comments on; Links chips and shared-bot teammates stay confined. */
  onOpenFile: BotPanelOpenFile
  home: Parameters<typeof MobileBotSettingsTab>[0]['home']
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const keyboardLift = useMobileSessionKeyboardLift(insets.bottom)
  const { bot } = props.routeBot
  const [tab, setTab] = useState<PanelTab>('items')
  const scrollDivider = useNavBarScrollDivider()
  const direct = isDirectBotPanelOpen(props.open, props.docked)
  const listShown = props.shown && !direct
  const pager = useBotPanelPager(direct, props.onClose)
  const { message, action, showToast } = useTransientToast()
  const automations = useBotPanelAutomations(props, pager, showToast)
  const [sheet, setSheet] = useState<BotItemSheet | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [filter, setFilter] = useState<BotItemFilter>(BOT_ITEM_NO_FILTER)
  const [boxHeight, setBoxHeight] = useState(0)
  const now = useNow(60_000, props.shown)

  // Each open starts on Items with nothing selected (useBotItemsPageLanding moves to its page).
  const [opened, setOpened] = useState(props.open)
  if (props.open !== opened) {
    setOpened(props.open)
    setSelected(new Set())
    setTab('items')
  }
  const { settings, showSettings } = useBotItemsPageLanding(props.open, pager)
  // Whether it is still in front when a worker lookup lands.
  const shownRef = useRef(props.shown)
  // What is in front (the page, and the item a walk shows on it), so a file lookup lands only where it was tapped.
  const frontRef = useRef('')
  useEffect(() => {
    shownRef.current = props.shown
  })
  useEffect(() => {
    scrollDivider.reset()
  }, [tab, scrollDivider])

  const items = usePhoneBotItems({
    client: props.client,
    hostKey: props.hostKey,
    botId: bot.id,
    chatIds: null,
    showing: listShown,
    reads: props.routeBot.itemReads
  })
  const walk = usePhoneBotItemWalk({ items, pager, showToast, opened: props.open })
  const selectedItems = [...(items.read?.items ?? []), ...items.items].filter((item) =>
    selected.has(item.uid)
  )
  // A filter shows other items, so it starts a new selection.
  const changeFilter = (next: BotItemFilter) => {
    setSelected(new Set())
    setFilter(next)
  }
  const staleDays = botItemStaleDays(bot.itemsStale)
  const tree = usePhoneBotChatTree({
    client: props.client,
    botId: bot.id,
    // An item the chat opened shows no list, but its linked worker opens at once from the tree.
    showing: props.shown && (!direct || 'fromChat' in props.open),
    reads: props.routeBot.reads
  })
  const accessRequests = useBotAccessRequests({
    client: props.client,
    routeBot: props.routeBot,
    visible: props.shown && (!direct || 'access' in props.open),
    showToast
  })
  const access = useBotAccessDecisionPage(
    { accessRequests, client: props.client, open: props.open, pager },
    bot,
    showToast
  )
  const deleteChat = useMobileBotChatDelete(props, automations.present, showToast)
  const { asks, count: needsYou } = usePhonePanelNeedsYouAsks({
    client: listShown && pager.page !== 'settings' ? props.client : null,
    panel: { ...props, accessRequests },
    chats: tree.kind === 'tree' ? tree.chats : null,
    items,
    staleDays,
    now
  })

  const seenAtOpen = useBotItemsSeenAtOpen(
    listShown,
    items.landed ? items.read : null,
    props.client,
    bot.id,
    items.noteSeen
  )

  const upNext = useBotUpNext({
    client: props.client,
    botId: bot.id,
    upNext: props.routeBot.activity?.upNext,
    showing: listShown,
    showToast,
    onStart: props.onStartSuggestion,
    refresh: props.routeBot.refresh,
    online: props.online
  })
  const moves = useBotItemMoves({ client: props.client, hostName: props.hostName, showToast })
  // A write the host took ends the selection it came from.
  const clearOnWrite = (ok: boolean): boolean => {
    if (ok) {
      setSelected(new Set())
    }
    return ok
  }

  const openWorker = (worker: BotChatTreeWorker) =>
    openBotItemWorker(worker, {
      client: props.client,
      loaded:
        tree.kind === 'tree'
          ? tree.chats.flatMap((chat) => [...chat.running, ...chat.finished])
          : [],
      open: props.treeActions.openWorker,
      room: props.onOpenRoom,
      current: () => shownRef.current,
      showToast
    })

  const switchTab = (next: PanelTab) => {
    setSelected(new Set())
    setTab(next)
  }
  const after = (
    <>
      {automations.tab}
      {props.routeBot.activity?.upNext ? (
        <MobileBotUpNext
          botName={bot.name}
          upNext={props.routeBot.activity.upNext}
          actions={upNext}
        />
      ) : null}
    </>
  )

  let body: ReactNode
  if (tab === 'items') {
    body = (
      <ScrollAnimated.ScrollView
        {...scrollDivider.scrollProps}
        style={styles.scroll}
        contentContainerStyle={
          selectedItems.length > 0 ? styles.scrollSelecting : styles.scrollContent
        }
        showsVerticalScrollIndicator={false}
      >
        <MobileBotItemsTab
          bot={bot}
          items={items}
          filter={filter}
          onClearFilter={() => changeFilter(BOT_ITEM_NO_FILTER)}
          staleDays={staleDays}
          seenEventId={seenAtOpen ?? items.read?.seenEventId ?? 'e0'}
          now={now}
          online={props.online}
          hostName={props.hostName}
          selected={selected}
          onSelected={setSelected}
          onOpen={walk.open}
          onOpenHome={homeChatAction(tree, props.treeActions)}
          setSheet={setSheet}
          after={after}
          asks={asks}
          askOpeners={{
            chat: props.treeActions.openChat,
            worker: openWorker,
            access: access.review,
            decline: async (request) =>
              (await accessRequests?.decide(request, 'declined')) ?? false,
            connector: showSettings
          }}
          client={props.client}
          listVisible={props.shown && pager.page === null}
          showToast={showToast}
        />
      </ScrollAnimated.ScrollView>
    )
  } else if (tab === 'chats') {
    body = (
      <MobileBotChatsTab
        bot={bot}
        hostKey={props.hostKey}
        client={props.client}
        tree={tree}
        // Its worker opens through the page, whose toast says when it can't be found.
        treeActions={{ ...props.treeActions, openWorker, ...(deleteChat ? { deleteChat } : {}) }}
        online={props.online}
        hostName={props.hostName}
        scrollProps={scrollDivider.scrollProps}
      />
    )
  } else {
    body = (
      <View style={styles.scroll}>
        <MobileFileExplorerPanel
          hostId={props.hostId}
          worktreeId={props.worktreeId}
          name={bot.name}
          embedded
          headerless
          scrollProps={scrollDivider.scrollProps}
        />
      </View>
    )
  }

  const page = pager.page
  const shownItem = page?.startsWith('item:') ? walk.shown(page.slice('item:'.length)) : null
  const front = `${page ?? ''}\n${shownItem?.uid ?? ''}`
  const stillInFront = () => shownRef.current && frontRef.current === front
  const { openingNow, openItemChat } = useItemChatOpening(props.shown, front, (item, chatId) =>
    props.onOpenItemChat(item, chatId, { showToast, isCancelled: () => !stillInFront() })
  )
  const openingFromList = useRefreshHint(openingNow !== null && !shownItem)
  const main = (
    <View style={styles.root}>
      <MobileBotPanelHeader
        refreshing={openingFromList}
        name={bot.name}
        sub={`${botAgentLabel(bot.agent)} · ${props.hostName}`}
        docked={props.docked}
        onBack={props.onClose}
        tab={tab}
        onTab={switchTab}
        needsYou={needsYou}
        needsYouOnly={filter.needsYou}
        onNeedsYouOnly={() => changeFilter({ ...filter, needsYou: !filter.needsYou })}
        onSettings={() => showSettings(undefined)}
        dividerOpacity={scrollDivider.dividerOpacity}
      />
      <View style={styles.inset}>
        {body}
        {tab === 'items' && selectedItems.length > 0 ? (
          <MobileBotItemSelectionBar
            count={selectedItems.length}
            onMove={() => setSheet({ kind: 'move', items: selectedItems })}
            onClear={() => setSelected(new Set())}
          />
        ) : null}
      </View>
    </View>
  )

  useEffect(() => {
    frontRef.current = front
  })
  const fileOpener: BotItemFileOpener = (path, options) =>
    props.onOpenFile(path, showToast, stillInFront, options)
  const pageNode =
    page === 'settings' ? (
      <SheetPageScroll style={styles.scroll}>
        <MobileBotSettingsTab
          key={settings.opens}
          initialPage={settings.at}
          pageOnly={direct === true && 'settings' in props.open}
          onBack={{
            label: t('bots.panel.backTo', 'Back to {{name}}', { name: bot.name }),
            onPress: pager.close
          }}
          routeBot={props.routeBot}
          client={props.client}
          showToast={showToast}
          online={props.online}
          hostName={props.hostName}
          home={props.home}
          accessRequests={accessRequests}
          onAskInChat={props.onStartSuggestion}
          onOpenFile={fileOpener}
          upNext={upNext}
        />
      </SheetPageScroll>
    ) : page === 'access' ? (
      access.page
    ) : page?.startsWith('automation:') ? (
      automations.page(page.slice('automation:'.length))
    ) : shownItem ? (
      <MobileBotItemPage
        key={shownItem.uid}
        {...shownItem}
        client={props.client}
        hostKey={props.hostKey}
        hostId={props.hostId}
        executionHost={props.executionHost}
        bot={bot}
        showToast={showToast}
        reads={props.routeBot.itemReads}
        online={props.online}
        hostName={props.hostName}
        direct={direct}
        onBack={pager.close}
        setSheet={setSheet}
        onOpenChat={openItemChat}
        openingChat={openingNow?.chatId}
        onOpenWorker={openWorker}
        onOpenFile={fileOpener}
        onCommentBoxHeight={setBoxHeight}
      />
    ) : null

  const detail = pageNode && <View style={[styles.inset, styles.screen]}>{pageNode}</View>
  // The page stays outside the sheets' host, which moves its children into a Modal while one shows.
  return (
    <>
      <View
        aria-busy={openingNow !== null}
        style={[
          styles.root,
          styles.screen,
          // Docked, the session's bar is above the column.
          { paddingTop: props.docked ? 0 : insets.top, paddingBottom: insets.bottom + keyboardLift }
        ]}
      >
        {direct ? detail : <OptionPager pager={pager} main={main} page={detail} fill />}
        <TransientToast message={message} action={action} bottomInset={shownItem ? boxHeight : 0} />
      </View>
      <BottomDrawerModalHost>
        <MobileBotItemSheets
          sheet={sheet}
          setSheet={setSheet}
          online={props.online}
          hostName={props.hostName}
          onSelect={
            tab === 'items' && !shownItem ? (item) => setSelected(new Set([item.uid])) : null
          }
          onOpenChat={openItemChat}
          move={async (moved, to, reason) => clearOnWrite(await moves.move(moved, to, reason))}
          snooze={async (snoozed, until) => clearOnWrite(await moves.snooze(snoozed, until))}
        />
        {automations.sheets}
      </BottomDrawerModalHost>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  // As the MCP servers page: the sheet's surface, so its pages keep the colours they were drawn on.
  screen: { backgroundColor: colors.sheetSurface },
  // Groups and pages sit at Settings' inset, as they did in the sheet.
  inset: { flex: 1, paddingHorizontal: layout.groupInset },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: spacing.lg },
  scrollSelecting: { paddingBottom: 72 }
}))
