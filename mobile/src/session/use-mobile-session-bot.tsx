import type { MobileSessionBotScope } from './mobile-session-bot-scope'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import {
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { botItemPaneKey, botItemUidOfPaneKey } from '#shared/bots/chats/bot-notification-pane-keys'
import type { BotPanelOpen } from '../bots/panel/MobileBotPanel'
import {
  BOT_ITEMS_OPEN_PANE_KEY,
  BOT_ITEMS_RESTORED_PARAM,
  BOT_SETTINGS_OPEN_PANE_KEY,
  botItemsPageKey,
  botItemsPageOpenParam,
  isBotItemsPageInFront,
  useBotItemsPageInFront,
  useCoverUntilBotItemsPage,
  useBotItemsPagePublished
} from '../bots/items/bot-items-page-host'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { botHomeChatReset, botSessionStart } from '../bots/core/bot-sheet-operations'
import { mobileAgentSessionRefusalText } from './native-chat/agent-session/mobile-agent-session-refusal-text'
import { readAgentSessionErrorRefusal } from '#shared/agent-session/failures/agent-session-write-failure'
import { readHostNewChatAgents } from '../bots/create/new-bot-host-reads'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isBotAgent, type BotAgent } from '#shared/bot-types'
import {
  hostBotSideChatAgents,
  type BotNewChatAgent
} from '#shared/bots/settings/bot-agent-choices'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { botStatusLine } from '../bots/host-bot-row-facts'
import { botHomeWorktreeId, hostBotsKey } from '../bots/core/host-bots-read'
import { readListedHostBots } from '../bots/core/host-bot-store'
import { readBotItemNumberTarget } from '../bots/items/bot-item-number-open'
import { botStatusFromDots, useBotAgentLabels } from '../bots/core/mobile-bot-sheet-copy'
import { useLeaveMovedBot } from './use-leave-moved-bot'
import { useRouteBot } from '../bots/panel/use-route-bot'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { useRouteShown } from '../navigation/route-shown'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useRouteCapability } from '../worktree/execution-hosts/use-workspace-client'
import { agentDotState, type AgentDotState } from '../worktree/agent-lineage/agent-row-display'
import {
  launchedSelection,
  withLaunchReply,
  withoutUnansweredLaunch
} from './tabs/pending-session-selection'
import type { MobileNewTabBotActions } from './tabs/MobileNewTabSheet'
import { BOT_ITEMS_LIST_REQUEST, type MobileSessionItemLink } from './mobile-session-item-target'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import { useSessionRouteRequest } from './use-session-route-request'
import { useOpenMobileSession } from './use-open-mobile-session'
import { ITEM_ONLY_PARAM } from '../navigation/host-stack-navigation'
import { failToast } from '../components/feedback/fail-toast'

const ITEMS_LIST: BotPanelOpen = { tab: 'items' }

/** A bot's home route: its header facts, its Items page, and its new chats from +; `access`, an access
 *  request its push asked to review, opens on the Items page. */
export function useMobileSessionBot(
  scope: MobileSessionBotScope,
  access: MobileSessionItemLink['access'] = null
) {
  const { hostId, worktreeId, isFolderWorkspaceRoute, itemOnly } = scope.route
  const { client, connState } = scope.connection
  const { visibleTabs } = scope.bulkClose
  const { pendingSelectionRef } = scope.selection
  const { fetchSessionTabs } = scope.tabReconciliation
  const { showToast } = scope.feedback
  const { getSendCompletionGeneration } = scope.nativeChat
  const { showCreateTabDrawer, botItemsPageSlot } = scope.sheets
  const { canDockItems, dockedPanel, setActivePanel } = scope.screenLayout
  const { handlePanelTap } = scope.panelRoutes
  const executionHost = useWorkspaceExecutionHost()
  const botsOnPhone = useRouteCapability(BOTS_MOBILE_RUNTIME_CAPABILITY)
  const pageKey = botItemsPageKey(hostId ?? '', worktreeId, executionHost, botItemsPageSlot)
  const itemsInFront = useBotItemsPageInFront(pageKey)
  const shown = useRouteShown()
  // Only a folder can be a bot's home, and only on a host that serves bots to phones.
  const mayBeBotHome = isFolderWorkspaceRoute && botsOnPhone && hostId !== undefined
  const botMoved = useLeaveMovedBot(
    { hostId, worktreeId },
    mayBeBotHome ? hostBotsKey(hostId, executionHost) : null,
    visibleTabs,
    itemsInFront
  )
  const routeBot = useRouteBot({
    client,
    connState,
    worktreeId,
    enabled: mayBeBotHome,
    // Its pushed Items page draws from this read; a chat opened over that page has its own.
    active: shown || itemsInFront,
    hostKey: hostBotsKey(hostId ?? '', executionHost)
  })
  // The Items page, on a host that serves items to phones.
  const itemsOnPhone = useRouteCapability(BOTS_ITEMS_RUNTIME_CAPABILITY) && routeBot !== null
  const t = useMobileTranslation()
  const agentLabel = useBotAgentLabels(hostId ? hostBotsKey(hostId, executionHost) : undefined)
  // A bot chat refused by a computer too old for it names that computer.
  const hostUpdateLine = useHostUpdateToast().message
  // Where the docked Items page shows; a pushed one carries its own. Closed, the next opens on the list.
  const [botPanel, setBotPanel] = useState<BotPanelOpen>(ITEMS_LIST)
  if (dockedPanel !== 'items' && botPanel !== ITEMS_LIST) {
    setBotPanel(ITEMS_LIST)
  }
  const refreshRouteBot = routeBot?.refresh
  // Every way in (the sidebar row, the bar's Items button, a chat's card or chip, a push) pushes the page,
  // or docks it beside the session where the screen is wide enough, as Files and Source control do.
  // A push waits for the session to publish the page: a notification can open a session whose surface
  // is still loading.
  const published = useBotItemsPagePublished(pageKey)
  const waiting = useRef<{ key: string; open: BotPanelOpen; restored?: boolean } | null>(null)
  const opener = useRef({
    pageKey,
    botItemsPageSlot,
    refreshRouteBot,
    canDockItems,
    setActivePanel,
    handlePanelTap,
    published
  })
  useEffect(() => {
    opener.current = {
      pageKey,
      botItemsPageSlot,
      refreshRouteBot,
      canDockItems,
      setActivePanel,
      handlePanelTap,
      published
    }
  })
  // Drop any queued open from a previous workspace so it never fires after switching workspaces.
  useEffect(() => {
    if (waiting.current && waiting.current.key !== pageKey) {
      waiting.current = null
    }
  }, [pageKey])
  const openBotPanelWithOptions = useCallback(
    (open: BotPanelOpen, options?: { restored?: boolean }) => {
      const now = opener.current
      now.refreshRouteBot?.()
      // A direct Activity open needs its own Back destination at every width.
      const only = 'only' in open && open.only
      if (now.canDockItems && !only) {
        setBotPanel(open)
        now.setActivePanel('items')
      } else if (now.published) {
        if ('tab' in open && isBotItemsPageInFront(now.pageKey)) {
          return
        }
        now.handlePanelTap('items', {
          at: botItemsPageOpenParam(open, now.botItemsPageSlot),
          ...(options?.restored ? { [BOT_ITEMS_RESTORED_PARAM]: '1' } : {}),
          ...(only ? { [ITEM_ONLY_PARAM]: '1' } : {})
        })
      } else {
        waiting.current = { key: now.pageKey, open, restored: options?.restored }
      }
    },
    []
  )
  // Stable, so the chat's cards and chips that hold it don't redraw with each session render.
  const openBotPanel = useCallback(
    (open: BotPanelOpen) => openBotPanelWithOptions(open),
    [openBotPanelWithOptions]
  )
  const routeBotId = routeBot?.bot.id
  const routeBotsKey = routeBot?.hostKey
  const openMobileSession = useOpenMobileSession()
  // An agent's `item:<n>` link, read on this route's computer and placed by the rule desktop uses: the
  // bot's own item opens here, another listed bot's on that bot's Home, any other says it isn't there.
  // A newer tap, or leaving this chat, screen or route, drops a reply still on its way, so it never
  // opens over what the owner went to.
  const itemLinkOpens = useRef(0)
  const openItemNumber = useCallback(
    async (number: number) => {
      if (!client || !routeBotId || !routeBotsKey || !hostId) {
        return
      }
      const open = ++itemLinkOpens.current
      const surface = getSendCompletionGeneration()
      const target = await readBotItemNumberTarget(
        client,
        routeBotsKey,
        number,
        { id: routeBotId },
        () => readListedHostBots(routeBotsKey),
        t
      )
      if (
        open !== itemLinkOpens.current ||
        surface !== getSendCompletionGeneration() ||
        opener.current.pageKey !== pageKey
      ) {
        return
      }
      if (target.kind === 'failed') {
        failToast(showToast, target.line, 2400)
        return
      }
      target.seed()
      if (!target.opensFirst) {
        openBotPanel({ item: target.uid, fromChat: true })
        return
      }
      openMobileSession({
        hostId,
        executionHost,
        worktreeId: botHomeWorktreeId(target.opensFirst),
        name: target.opensFirst.name,
        paneKey: botItemPaneKey(target.uid),
        itemOnly: !opener.current.canDockItems
      })
    },
    [
      client,
      routeBotId,
      routeBotsKey,
      hostId,
      executionHost,
      pageKey,
      getSendCompletionGeneration,
      openBotPanel,
      openMobileSession,
      showToast,
      t
    ]
  )
  useEffect(() => {
    const pending = waiting.current
    if (pending && pending.key === pageKey && (published || canDockItems)) {
      waiting.current = null
      openBotPanelWithOptions(pending.open, { restored: pending.restored })
    }
  }, [pageKey, published, canDockItems, openBotPanelWithOptions])
  const paneRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  // Later notifications can reuse this session after an item opens its chat.
  const [initial] = useState(() => (itemOnly ? { paneRequest, accessId: access?.requestId } : null))
  const directAccess = useRef(initial?.accessId)
  const accessId = access && itemsOnPhone ? access.requestId : null
  useEffect(() => {
    if (accessId && access) {
      const only = directAccess.current === accessId
      directAccess.current = undefined
      access.reviewed()
      const list = accessId === BOT_ITEMS_LIST_REQUEST
      openBotPanel(list ? ITEMS_LIST : { access: accessId, ...(only ? { only: true } : {}) })
    }
  }, [accessId, access, openBotPanel])
  // An item question's push or cold/handed-off Items route opens once the bot is read.
  const openedPaneRequest = useRef<typeof paneRequest>(null)
  useEffect(() => {
    if (!itemsOnPhone || openedPaneRequest.current === paneRequest) {
      return
    }
    const itemUid = botItemUidOfPaneKey(paneRequest?.value)
    if (itemUid) {
      openedPaneRequest.current = paneRequest
      openBotPanel(
        initial?.paneRequest === paneRequest ? { item: itemUid, only: true } : { item: itemUid }
      )
    } else if (paneRequest?.value === BOT_ITEMS_OPEN_PANE_KEY) {
      openedPaneRequest.current = paneRequest
      openBotPanelWithOptions(ITEMS_LIST, { restored: true })
    } else if (paneRequest?.value === BOT_SETTINGS_OPEN_PANE_KEY) {
      openedPaneRequest.current = paneRequest
      openBotPanel({
        settings: undefined,
        ...(initial?.paneRequest === paneRequest ? { only: true } : {})
      })
    }
  }, [paneRequest, itemsOnPhone, initial, openBotPanel, openBotPanelWithOptions])
  const opensSettings = initial?.paneRequest?.value === BOT_SETTINGS_OPEN_PANE_KEY
  const coverBot = useCoverUntilBotItemsPage(
    pageKey,
    Boolean(initial?.accessId || opensSettings || botItemUidOfPaneKey(initial?.paneRequest?.value))
  )
  const now = useNow(60_000, routeBot !== null)

  const botStatus = useMemo(() => {
    if (!routeBot) {
      return null
    }
    // The host list's roll-up when it has drawn this bot.
    const homeDots: AgentDotState[] = visibleTabs.flatMap((tab) =>
      tab.type === 'terminal' && tab.agentStatus && !tab.agentStatus.restoredUnconfirmed
        ? [agentDotState(tab.agentStatus, now)]
        : tab.type === 'agent-session' && tab.chatStatus
          ? [agentDotState(tab.chatStatus, now)]
          : []
    )
    const status =
      routeBot.listStatus ??
      botStatusFromDots(
        homeDots,
        (routeBot.activity?.workers ?? []).map((row) => row.dot),
        routeBot.bot.paused
      )
    // The Allow/Deny card above the composer is the one approval surface; the header keeps its connection line.
    return status === 'permission' && !routeBot.bot.paused
      ? null
      : { status, line: botStatusLine(status, routeBot.bot, t) }
  }, [routeBot, visibleTabs, now, t])

  // The agents enabled on the host, as its + menu lists them, read as + opens; only the bot's own
  // until then, or when the host can't say. A list read for another bot, agent, host or connection
  // is never shown.
  const routeBotAgent = routeBot?.bot.agent
  const sideChatsKey =
    routeBotId && routeBotsKey && routeBotAgent
      ? `${routeBotsKey}\n${routeBotId}\n${routeBotAgent}`
      : null
  const [agentChoices, setAgentChoices] = useState<{
    client: RpcClient
    key: string
    agents: readonly BotNewChatAgent<string, string>[] | null
  } | null>(null)
  useEffect(() => {
    if (!showCreateTabDrawer || !client || !sideChatsKey || !routeBotAgent) {
      return
    }
    const reading = new AbortController()
    void readHostNewChatAgents(client, routeBotAgent, reading.signal).then(
      (agents) => {
        if (!reading.signal.aborted) {
          setAgentChoices({ client, key: sideChatsKey, agents })
        }
      },
      () => undefined
    )
    return () => reading.abort()
  }, [showCreateTabDrawer, client, sideChatsKey, routeBotAgent])
  const hostAgents =
    agentChoices?.client === client && agentChoices.key === sideChatsKey
      ? agentChoices.agents
      : null
  const [confirmingHomeChat, setConfirmingHomeChat] = useState(false)

  // Opens the chat the host made, armed before asking so a tab picked meanwhile wins over it.
  const openBotChat = async (ask: () => Promise<string>) => {
    const lock = `bot-chat:${Date.now().toString(36)}`
    pendingSelectionRef.current = launchedSelection(lock, {}, null)
    try {
      const sessionId = await ask()
      pendingSelectionRef.current = withLaunchReply(pendingSelectionRef.current, lock, {
        sessionId
      })
      void fetchSessionTabs()
    } catch (error) {
      pendingSelectionRef.current = withoutUnansweredLaunch(pendingSelectionRef.current, lock)
      triggerError()
      // A refused chat says why in chat's words; other host errors are codes, not sentences for the owner.
      const refusal = readAgentSessionErrorRefusal(error)
      if (refusal) {
        showToast(mobileAgentSessionRefusalText(refusal, t, hostUpdateLine), 2400)
      } else {
        failToast(showToast, t('bots.chatStartFailed', 'Couldn’t start the chat'), 1800)
      }
    }
  }

  const startSideChat = (botId: string, agent: BotAgent | undefined) => {
    if (client) {
      void openBotChat(
        async () =>
          botSessionStart.interpret(
            await botSessionStart.request(client, { botId, ...(agent ? { agent } : {}) })
          ).sessionId
      )
    }
  }

  const startNewHomeChat = (botId: string) => {
    setConfirmingHomeChat(false)
    if (client) {
      void openBotChat(async () => {
        const { sessionId } = botHomeChatReset.interpret(
          await botHomeChatReset.request(client, { botId })
        )
        // The bot's Home Chat is now this one.
        routeBot?.refresh()
        return sessionId
      })
    }
  }

  let botNewTabActions: MobileNewTabBotActions | null = null
  if (routeBot) {
    const homeChatHint = t('bots.newHomeChat.hint', 'starts fresh')
    botNewTabActions = {
      homeChat: {
        label: t('bots.newHomeChat.sheetLabel', 'Home chat'),
        status: homeChatHint,
        accessibilityLabel: `${t('bots.newHomeChat.action', 'New Home Chat')}, ${homeChatHint}`,
        renderIcon: () => <MobileBotAvatar avatar={routeBot.avatar} size={16} />,
        onPress: () => setConfirmingHomeChat(true)
      },
      sideChatsTitle: t('bots.sideChatsWith', 'Side chats with {{name}}', {
        name: routeBot.bot.name
      }),
      // An agent this build can't name is left out, but for the bot's own: a chat on that names
      // none, so the host starts its own. Another the host can't start a chat on now stays listed,
      // as on desktop, but can't be tapped. The bot's own stays tappable when listed, as before (a
      // host still checking its agents calls every one unavailable); if it can't start, the host's
      // refusal says why.
      sideChats: hostBotSideChatAgents(
        routeBot.bot,
        hostAgents?.filter(({ agent }) => isBotAgent(agent) || agent === routeBot.bot.agent) ?? null
      ).map(({ agent, unavailable }) => {
        const agentName = agentLabel(agent)
        const unavailableLabel =
          unavailable && agent !== routeBot.bot.agent
            ? t('bots.newAgentChatUnavailable', 'Unavailable')
            : undefined
        const chatAccessibilityLabel = t('bots.newAgentChat', 'New {{agent}} Chat', {
          agent: agentName
        })
        return {
          id: agent,
          label: agentName,
          accessibilityLabel: unavailableLabel
            ? `${chatAccessibilityLabel}, ${unavailableLabel}`
            : chatAccessibilityLabel,
          renderIcon: () => <MobileAgentIcon agentId={agent} size={16} />,
          ...(unavailableLabel ? { disabled: true, status: unavailableLabel } : {}),
          onPress: () =>
            startSideChat(
              routeBot.bot.id,
              agent !== routeBot.bot.agent && isBotAgent(agent) ? agent : undefined
            )
        }
      })
    }
  }

  return {
    routeBot,
    botMoved,
    coverBot,
    coverTitle: opensSettings
      ? t('common.loading', 'Loading…')
      : t('session.routeScreen.openingItem', 'Opening item'),
    botStatus,
    itemsOnPhone,
    botPanel,
    openBotPanel,
    openItemNumber: itemsOnPhone ? openItemNumber : null,
    botNewTabActions,
    confirmingHomeChat,
    setConfirmingHomeChat,
    startNewHomeChat
  }
}
