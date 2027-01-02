// The bot's Items page: the desktop's right panel as a page over the bot's session (or docked beside it),
// on a host that serves items to phones. Tabs Items · Chats · Files, Items first; the gear pushes the bot's
// settings, and an item, an access request or an automation opens as a page pushed over it, with Back
// returning one page at a time. Its toast sits just above the bottom, or above an item page's comment box.
import { useReducer, useRef, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, View, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  BOT_ITEM_NO_FILTER,
  botItemStaleDays,
  isBotItemUnseen,
  NO_BOT_ITEM_READ_MARKS,
  withBotItemRead,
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
import { RouteShownContext, useRouteShown } from '../../navigation/route-shown'
import {
  type BotPanelOpen,
  isDirectBotPanelOpen,
  useBotItemsPageLanding,
  useBotPanelPager
} from '../items/use-bot-items-page-landing'
import { useMobileSessionKeyboardLift } from '../../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { layout, spacing } from '../../theme/mobile-theme'
import { NavRailGround, useNavRail } from '../../layout/nav-rail'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileGroupRoomTarget } from '../../session/native-chat/agent-session/mobile-group-member-room'
import { BotHostConnectedContext } from './bot-host-connected'
import { MobileBotChatsTab, homeChatAction } from './MobileBotChatsTab'
import { MobileBotSettingsTab } from '../settings/MobileBotSettingsTab'
import { useNavBarScrollDivider } from '../../components/nav-bar/NavBar'
import { SheetHeaderInRailContext } from '../../components/nav-bar/RailSheetHeader'
import { SheetPageScroll } from '../../components/nav-bar/sheet-page-scroll'
import { MobileBotUpNext } from '../automations/MobileBotUpNext'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { MobileAgentHostContext, mobileAgentHostKey } from '../../agents/mobile-agent-host-context'
import { useMobileRegisteredAgents } from '../../session/native-chat/agent-session/use-mobile-registered-agent'
import { useBotAgentLabel } from '../core/mobile-bot-sheet-copy'
import type { BotChatTreeActions } from '../chat-tree/MobileBotChatTree'
import { useBotAccessRequests } from '../access/use-bot-access-requests'
import { useBotUpNext } from '../automations/use-bot-up-next'
import type { RouteBot } from './use-route-bot'
import { usePhoneBotChatTree } from '../chat-tree/use-phone-bot-chat-tree'
import { useBotItemsSeenAtOpen } from '../items/use-bot-items-seen-at-open'
import type { BotItemFileOpener, BotPanelOpenFile } from '../items/bot-item-file-open'
import { itemChatTarget, type BotChatTarget } from '../items/item-chat-target'
import { MobileBotItemPage } from '../items/MobileBotItemPage'
import { MobileBotItemSheets, type BotItemSheet } from '../items/MobileBotItemSheets'
import { MobileBotItemSelectionBar } from '../items/MobileBotItemSelectionBar'
import { MobileBotItemsTab } from '../items/MobileBotItemsTab'
import { MobileBotPanelHeader, type PanelTab } from './MobileBotPanelHeader'
import { useBotItemMoves } from '../items/use-bot-item-moves'
import { useNeedsYouAnswersOwner } from '../items/needs-you-held-answers'
import { usePhoneBotItems } from '../items/use-phone-bot-items'
import { usePhoneBotItemWalk } from '../items/use-phone-bot-item-walk'
import { openBotItemWorker } from '../items/bot-item-worker-open'
import { useBotItemVisit } from '../items/use-bot-item-visit'
import { useOptionalRpcClientContext } from '../../transport/connection/rpc-client-context-contract'
import type { MobileSessionRouteParams } from '../../session/mobile-session-route'
import { useBotAccessDecisionPage } from '../access/MobileBotAccessDecision'
import { useBotPanelAutomations } from '../automations/use-bot-panel-automations'
import { useMobileBotChatDelete } from '../chat-tree/MobileBotChatDelete'
import { failToast } from '../../components/feedback/fail-toast'

// Files keeps its own place, and reads its folders again as it opens.
const PANEL_TABS: readonly PanelTab[] = ['items', 'chats', 'files']

export type { BotPanelOpen } from '../items/use-bot-items-page-landing'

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
  /** The host answers right now (`BotHostConnectedContext`). */
  connected: boolean
  /** The host answers, a short drop aside: off, writes wait and say so. */
  online: boolean
  /** The computer the bot runs on, for "Studio Mac is offline." */
  hostName: string
  /** False while `hostName` is the fallback stand-in rather than the computer's real name. */
  hostNameKnown: boolean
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
  /** Opens one of the bot's chats: over the page, or beside it while docked. */
  onOpenChat: (chat: BotChatTarget) => void
  onOpenSession: (session: MobileSessionRouteParams) => void
  /** Opens the room a group member's chat is answered in, over the page. */
  onOpenRoom: (room: MobileGroupRoomTarget, directHostId?: string) => void
  /** Opens a file an item links or comments on; Links chips and shared-bot teammates stay confined. */
  onOpenFile: BotPanelOpenFile
  home: Parameters<typeof MobileBotSettingsTab>[0]['home']
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const inRail = useNavRail()
  const insets = useSafeAreaInsets()
  const panelRef = useRef<HostInstance>(null)
  const keyboardLift = useMobileSessionKeyboardLift(insets.bottom, panelRef)
  // An item's page rides the keyboard itself, so the panel stays put while the toast still has to clear it.
  const toastLift = useMobileSessionKeyboardLift(insets.bottom)
  const { bot } = props.routeBot
  // Reads the computer's agents only for the name of one this build doesn't know.
  useMobileRegisteredAgents(props.client, !isTuiAgent(bot.agent))
  const agentHost = mobileAgentHostKey(props.hostKey)
  const agentLabel = useBotAgentLabel(bot.agent, agentHost)
  const [tab, setTab] = useState<PanelTab>('items')
  const [visited, setVisited] = useState<ReadonlySet<PanelTab>>(new Set(['items']))
  const dividers = {
    items: useNavBarScrollDivider(),
    chats: useNavBarScrollDivider(),
    files: useNavBarScrollDivider()
  }
  const direct = isDirectBotPanelOpen(props.open, props.docked)
  // Opened alone on its list, Settings holds every page as the gear's does.
  const settingsList = 'settings' in props.open && props.open.settings === undefined
  const listShown = props.shown && !direct
  const pager = useBotPanelPager(direct, props.onClose)
  const { message, action, showToast } = useTransientToast()
  // Behind an item opened alone there is no list to own them.
  useNeedsYouAnswersOwner(props.shown && direct, showToast)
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
  const clients = useOptionalRpcClientContext()

  const items = usePhoneBotItems({
    client: props.client,
    hostKey: props.hostKey,
    botId: bot.id,
    chatIds: null,
    showing: listShown,
    reads: props.routeBot.itemReads
  })
  const walk = usePhoneBotItemWalk({ items, pager, showToast, opened: props.open })
  const listed = [...(items.read?.items ?? []), ...items.items]
  const selectedItems = listed.filter((item) => selected.has(item.uid))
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
    visible: props.shown && (!direct || 'access' in props.open || settingsList),
    showToast
  })
  const access = useBotAccessDecisionPage(
    { accessRequests, client: props.client, open: props.open, pager },
    bot,
    showToast
  )
  const deleteActions = useMobileBotChatDelete(props, automations.present, showToast)
  const { asks, count: needsYou } = usePhonePanelNeedsYouAsks({
    client: listShown && pager.page !== 'settings' ? props.client : null,
    panel: { ...props, online: props.connected, accessRequests },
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

  const seenEventId = seenAtOpen ?? items.read?.seenEventId ?? 'e0'
  const [readMarks, noteRead] = useReducer(withBotItemRead, NO_BOT_ITEM_READ_MARKS)
  const isUnseen = (item: BotItem) => isBotItemUnseen(item, seenEventId, readMarks)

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
  const moves = useBotItemMoves({ ...props, showToast })
  // The rows move at once, so the tap ends the selection it came from; a write that fails gives it back.
  const endSelection = async (write: Promise<boolean>): Promise<boolean> => {
    const picked = selected
    const none: ReadonlySet<string> = new Set()
    setSelected(none)
    const ok = await write
    if (!ok) {
      setSelected((now) => (now === none ? picked : now))
    }
    return ok
  }

  const page = pager.page
  const shownItem = page?.startsWith('item:') ? walk.shown(page.slice('item:'.length)) : null
  const visit = useBotItemVisit(
    props.shown,
    `${props.hostKey}\n${bot.id}\n${tab}\n${page ?? ''}\n${shownItem?.uid ?? ''}`,
    props.client
  )
  const openWorker = (worker: BotChatTreeWorker) =>
    openBotItemWorker(worker, {
      client: props.client,
      loaded:
        tree.kind === 'tree'
          ? tree.chats.flatMap((chat) => [...chat.running, ...chat.finished])
          : [],
      hostId: props.hostId,
      executionHost: props.executionHost,
      getAllClients: clients?.getAllClients,
      open: props.onOpenSession,
      room: props.onOpenRoom,
      current: visit(),
      showToast: (message) => failToast(showToast, message)
    })

  const openChat: BotChatTreeActions['openChat'] = (chat) =>
    props.onOpenChat({ chatId: chat.chatId ?? null, home: chat.origin === 'home' })
  const treeActions = { openChat, openWorker }
  const switchTab = (next: PanelTab) => {
    setSelected(new Set())
    setVisited((current) => (current.has(next) ? current : new Set(current).add(next)))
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

  const tabs: Record<PanelTab, () => ReactNode> = {
    items: () => (
      <ScrollAnimated.ScrollView
        {...dividers.items.scrollProps}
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
          seenEventId={seenEventId}
          isUnseen={isUnseen}
          now={now}
          online={props.online}
          hostName={props.hostName}
          selected={selected}
          onSelected={setSelected}
          onOpen={walk.open}
          onOpenHome={homeChatAction(tree, treeActions)}
          setSheet={setSheet}
          after={after}
          asks={asks}
          askOpeners={{
            chat: openChat,
            worker: openWorker,
            access: access.review,
            decline: async (request) =>
              (await accessRequests?.decide(request, 'declined')) ?? false,
            connector: showSettings
          }}
          client={props.client}
          panelShown={props.shown && tab === 'items'}
          listVisible={props.shown && pager.page === null && tab === 'items'}
          showToast={showToast}
        />
      </ScrollAnimated.ScrollView>
    ),
    chats: () => (
      <MobileBotChatsTab
        bot={bot}
        hostKey={props.hostKey}
        client={props.client}
        tree={tree}
        // Its worker opens through the page, whose toast says when it can't be found.
        treeActions={{ ...treeActions, ...deleteActions }}
        online={props.online}
        hostName={props.hostName}
        scrollProps={dividers.chats.scrollProps}
        list={dividers.chats.list}
      />
    ),
    files: () => (
      <View style={styles.scroll}>
        <MobileFileExplorerPanel
          hostId={props.hostId}
          worktreeId={props.worktreeId}
          name={bot.name}
          embedded
          headerless
          scrollProps={dividers.files.scrollProps}
          list={dividers.files.list}
        />
      </View>
    )
  }

  const main = (
    <View style={styles.root}>
      <MobileBotPanelHeader
        name={bot.name}
        sub={`${agentLabel} · ${props.hostName}`}
        docked={props.docked}
        onBack={props.onClose}
        tab={tab}
        onTab={switchTab}
        needsYou={needsYou}
        needsYouOnly={filter.needsYou}
        onNeedsYouOnly={() => changeFilter({ ...filter, needsYou: !filter.needsYou })}
        onSettings={() => showSettings(undefined)}
        dividerOpacity={dividers[tab].dividerOpacity}
      />
      <View style={styles.inset}>
        {PANEL_TABS.map((id) =>
          id === tab || (id !== 'files' && visited.has(id)) ? (
            <KeptTab key={id} active={id === tab}>
              {tabs[id]()}
            </KeptTab>
          ) : null
        )}
        {tab === 'items' ? (
          <MobileBotItemSelectionBar
            count={selectedItems.length}
            onMove={() => setSheet({ kind: 'move', items: selectedItems })}
            onClear={() => setSelected(new Set())}
          />
        ) : null}
      </View>
    </View>
  )

  const fileOpener: BotItemFileOpener = (path, options) =>
    props.onOpenFile(path, showToast, visit(), options)
  const openItemChat = (item: BotItem, chatId?: string) =>
    props.onOpenChat(itemChatTarget(item, chatId))
  const pageNode =
    page === 'settings' ? (
      // Settings insets its own pages, which slide edge to edge.
      <SheetPageScroll style={styles.scroll} inset={layout.groupInset}>
        <MobileBotSettingsTab
          key={settings.opens}
          initialPage={settings.at}
          pageOnly={direct && 'settings' in props.open && !settingsList}
          onBack={{
            label: t('bots.panel.backTo', 'Back to {{name}}', { name: bot.name }),
            onPress: pager.close
          }}
          routeBot={props.routeBot}
          client={props.client}
          showToast={showToast}
          online={props.online}
          hostName={props.hostName}
          hostNameKnown={props.hostNameKnown}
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
        onOpenWorker={openWorker}
        onOpenFile={fileOpener}
        onCommentBoxHeight={setBoxHeight}
        rowOf={(uid) => (direct ? null : (listed.find((item) => item.uid === uid) ?? null))}
        isNew={isUnseen}
        onRead={noteRead}
        roomBelow={insets.bottom}
      />
    ) : null

  const detail = pageNode && (
    <View style={[page === 'settings' ? styles.scroll : styles.inset, styles.screen]}>
      {pageNode}
    </View>
  )
  // The page stays outside the sheets' host, which moves its children into a Modal while one shows.
  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      <BotHostConnectedContext value={props.connected}>
        <View
          ref={panelRef}
          style={[
            styles.root,
            styles.screen,
            // Docked, the session's bar is above the column.
            {
              paddingTop: props.docked ? 0 : insets.top,
              paddingBottom: insets.bottom + keyboardLift
            }
          ]}
        >
          {inRail ? <NavRailGround color={colors.panelPage} /> : null}
          <SheetHeaderInRailContext value>
            {direct ? detail : <OptionPager pager={pager} main={main} page={detail} fill />}
          </SheetHeaderInRailContext>
          <TransientToast
            message={message}
            action={action}
            bottomInset={insets.bottom + (shownItem ? boxHeight : 0)}
            lift={toastLift}
          />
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
            move={(moved, to, reason) => endSelection(moves.move(moved, to, reason))}
            snooze={(snoozed, until) => endSelection(moves.snooze(snoozed, until))}
          />
          {automations.sheets}
        </BottomDrawerModalHost>
      </BotHostConnectedContext>
    </MobileAgentHostContext.Provider>
  )
}

/** A tab stays as it was left while another shows: hidden, it holds no Back and pauses what a covered screen does. */
function KeptTab({ active, children }: { active: boolean; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const shown = useRouteShown()
  return (
    <RouteShownContext value={shown && active}>
      <View style={active ? styles.scroll : styles.hidden}>{children}</View>
    </RouteShownContext>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  // As the MCP servers page: the sheet's surface, so its pages keep the colours they were drawn on.
  screen: { backgroundColor: colors.panelPage },
  // Groups and pages sit at Settings' inset, as they did in the sheet.
  inset: { flex: 1, paddingHorizontal: layout.groupInset },
  scroll: { flex: 1 },
  hidden: { display: 'none' },
  scrollContent: { flexGrow: 1, paddingBottom: spacing.lg },
  scrollSelecting: { paddingBottom: 72 }
}))
