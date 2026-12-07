import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import {
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import {
  botItemPaneKey,
  botItemUidOfPaneKey
} from '../../../src/shared/bots/bot-notification-pane-keys'
import type { BotPanelOpen } from '../bots/MobileBotPanel'
import {
  BOT_ITEMS_OPEN_PANE_KEY,
  BOT_ITEMS_RESTORED_PARAM,
  botItemsPageKey,
  botItemsPageOpenParam,
  isBotItemsPageInFront,
  useBotItemsPagePublished
} from '../bots/bot-items-page-host'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { botHomeChatReset, botSessionStart } from '../bots/bot-sheet-operations'
import { mobileAgentSessionRefusalText } from './native-chat/agent-session/mobile-agent-session-refusal-text'
import { readAgentSessionErrorRefusal } from '../../../src/shared/agent-session/failures/agent-session-write-failure'
import { readBotAgentChoices } from '../bots/new-bot-host-reads'
import type { BotAgent } from '../../../src/shared/bot-types'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { botStatusLine } from '../bots/host-bot-row-facts'
import { botHomeWorktreeId, hostBotsKey } from '../bots/host-bots-read'
import { readListedHostBots } from '../bots/host-bot-store'
import { readBotItemNumberTarget } from '../bots/items/bot-item-number-open'
import { botAgentLabel, botStatusFromDots } from '../bots/mobile-bot-sheet-copy'
import { useRouteBot } from '../bots/use-route-bot'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import type { BridgePaneTargetApplied } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { usePageBridgeClientIfPresent } from '../transport/connection/client-context.web'
import { useRouteCapability } from '../worktree/execution-hosts/use-workspace-client'
import { agentDotState, type AgentDotState } from '../worktree/agent-lineage/agent-row-display'
import {
  launchedSelection,
  withLaunchReply,
  withoutUnansweredLaunch
} from './tabs/pending-session-selection'
import type { MobileSessionPanelRouteActionsModel } from './use-mobile-session-panel-route-actions'
import type { MobileNewTabBotActions } from './tabs/MobileNewTabSheet'
import type { MobileSessionItemLink } from './mobile-session-item-target'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import { useSessionRouteRequest, type SessionRouteRequest } from './use-session-route-request'
import { useOpenMobileSession } from './use-open-mobile-session'

const ITEMS_LIST: BotPanelOpen = { tab: 'items' }

/** A bot's home route: its header facts, its Items page, and its new chats from +; `access`, an access
 *  request its push asked to review, opens on the Items page. */
export function useMobileSessionBot(
  scope: MobileSessionPanelRouteActionsModel,
  access: MobileSessionItemLink['access'] = null
) {
  const {
    hostId,
    client,
    connState,
    worktreeId,
    isFolderWorkspaceRoute,
    visibleTabs,
    pendingSelectionRef,
    fetchSessionTabs,
    showToast,
    getSendCompletionGeneration,
    showCreateTabDrawer,
    canDockPanel,
    activePanel,
    setActivePanel,
    handlePanelTap,
    botItemsPageSlot
  } = scope
  const executionHost = useWorkspaceExecutionHost()
  const botsOnPhone = useRouteCapability(BOTS_MOBILE_RUNTIME_CAPABILITY)
  // Only a folder can be a bot's home, and only on a host that serves bots to phones.
  const routeBot = useRouteBot({
    client,
    connState,
    worktreeId,
    enabled: isFolderWorkspaceRoute && botsOnPhone && hostId !== undefined,
    hostKey: hostBotsKey(hostId ?? '', executionHost)
  })
  // The Items page, on a host that serves items to phones.
  const itemsOnPhone = useRouteCapability(BOTS_ITEMS_RUNTIME_CAPABILITY) && routeBot !== null
  const t = useMobileTranslation()
  // A bot chat refused by a computer too old for it names that computer.
  const hostUpdateLine = useHostUpdateToast().message
  // Where the docked Items page shows; a pushed one carries its own. Closed, the next opens on the list.
  const [botPanel, setBotPanel] = useState<BotPanelOpen>(ITEMS_LIST)
  if (activePanel !== 'items' && botPanel !== ITEMS_LIST) {
    setBotPanel(ITEMS_LIST)
  }
  const refreshRouteBot = routeBot?.refresh
  // Every way in (the sidebar row, the bar's Items button, a chat's card or chip, a push) pushes the page,
  // or docks it beside the session where the screen is wide enough, as Files and Source control do.
  // A push waits for the session to publish the page: a notification can open a session whose surface
  // is still loading.
  const pageKey = botItemsPageKey(hostId ?? '', worktreeId, executionHost, botItemsPageSlot)
  const published = useBotItemsPagePublished(pageKey)
  const paneRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const bridgeClient = usePageBridgeClientIfPresent()
  const waiting = useRef<{
    key: string
    open: BotPanelOpen
    restored?: boolean
    ack?: BridgePaneTargetApplied
    request?: SessionRouteRequest
  } | null>(null)
  const opener = useRef({
    pageKey,
    botItemsPageSlot,
    refreshRouteBot,
    canDockPanel,
    setActivePanel,
    handlePanelTap,
    published,
    bridgeClient
  })
  useEffect(() => {
    opener.current = {
      pageKey,
      botItemsPageSlot,
      refreshRouteBot,
      canDockPanel,
      setActivePanel,
      handlePanelTap,
      published,
      bridgeClient
    }
  })
  // Drop any queued open from a previous workspace so it never fires after switching workspaces.
  useEffect(() => {
    if (waiting.current && waiting.current.key !== pageKey) {
      waiting.current = null
    }
  }, [pageKey])
  const openBotPanelWithOptions = useCallback(
    (
      open: BotPanelOpen,
      options?: { restored?: boolean; ack?: BridgePaneTargetApplied; request?: SessionRouteRequest }
    ) => {
      const now = opener.current
      now.refreshRouteBot?.()
      if (now.canDockPanel) {
        waiting.current = null
        setBotPanel(open)
        now.setActivePanel('items')
        if (options?.ack) {
          now.bridgeClient?.notifyPaneTargetApplied(options.ack)
        }
      } else if (now.published) {
        waiting.current = null
        if (!('tab' in open && isBotItemsPageInFront(now.pageKey))) {
          now.handlePanelTap('items', {
            at: botItemsPageOpenParam(open, now.botItemsPageSlot),
            ...(options?.restored ? { [BOT_ITEMS_RESTORED_PARAM]: '1' } : {})
          })
        }
        if (options?.ack) {
          now.bridgeClient?.notifyPaneTargetApplied(options.ack)
        }
      } else {
        waiting.current = {
          key: now.pageKey,
          open,
          restored: options?.restored,
          ack: options?.ack,
          request: options?.request
        }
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
        showToast(target.line, 2400)
        return
      }
      if (!target.opensFirst) {
        openBotPanel({ item: target.uid })
        return
      }
      openMobileSession({
        hostId,
        executionHost,
        worktreeId: botHomeWorktreeId(target.opensFirst),
        name: target.opensFirst.name,
        paneKey: botItemPaneKey(target.uid)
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
    if (pending && pending.key === pageKey && (published || canDockPanel)) {
      waiting.current = null
      if (!pending.request || pending.request === paneRequest) {
        openBotPanelWithOptions(pending.open, { restored: pending.restored, ack: pending.ack })
      }
    }
  }, [pageKey, published, canDockPanel, paneRequest, openBotPanelWithOptions])
  // The page reads the bot's requests as it opens, so the push's request needs no route read.
  const accessId = access && itemsOnPhone ? access.requestId : null
  useEffect(() => {
    if (accessId && access) {
      access.reviewed()
      openBotPanel({ access: accessId })
    }
  }, [accessId, access, openBotPanel])
  // An item question's push or cold/handed-off Items route opens once the bot is read.
  const openedPaneRequest = useRef<typeof paneRequest>(null)
  useEffect(() => {
    if (waiting.current?.request && waiting.current.request !== paneRequest) {
      waiting.current = null
    }
    if (!itemsOnPhone || !paneRequest || openedPaneRequest.current === paneRequest) {
      return
    }
    const ack: BridgePaneTargetApplied = {
      worktreeId,
      paneKey: paneRequest.value,
      ...(paneRequest.intent ? { paneIntent: paneRequest.intent } : {}),
      ...(executionHost ? { executionHost } : {})
    }
    const itemUid = botItemUidOfPaneKey(paneRequest.value)
    if (itemUid) {
      openedPaneRequest.current = paneRequest
      openBotPanelWithOptions({ item: itemUid }, { ack, request: paneRequest })
    } else if (paneRequest.value === BOT_ITEMS_OPEN_PANE_KEY) {
      openedPaneRequest.current = paneRequest
      openBotPanelWithOptions(ITEMS_LIST, { restored: true, ack, request: paneRequest })
    }
  }, [executionHost, paneRequest, itemsOnPhone, openBotPanelWithOptions, worktreeId])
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
      : { status, line: botStatusLine(status, routeBot.bot.paused, t) }
  }, [routeBot, visibleTabs, now, t])

  // The agents the host can start a side chat on, read as + opens; only the bot's own until then.
  const [agentChoices, setAgentChoices] = useState<readonly BotAgent[] | null>(null)
  useEffect(() => {
    if (!showCreateTabDrawer || !client || !routeBotId) {
      return
    }
    let live = true
    void readBotAgentChoices(client).then((agents) => {
      if (live) {
        setAgentChoices(agents)
      }
    })
    return () => {
      live = false
    }
  }, [showCreateTabDrawer, client, routeBotId])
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
        showToast(t('bots.chatStartFailed', 'Couldn’t start the chat'), 1800)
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

  const botNewTabActions: MobileNewTabBotActions | null = routeBot
    ? {
        homeChat: {
          label: t('bots.newHomeChat.action', 'New Home Chat'),
          status: t('bots.newHomeChat.hint', 'starts fresh'),
          renderIcon: () => <MobileBotAvatar avatar={routeBot.avatar} size={16} />,
          onPress: () => setConfirmingHomeChat(true)
        },
        sideChatsTitle: t('bots.sideChatsWith', 'Side chats with {{name}}', {
          name: routeBot.bot.name
        }),
        // The bot's own agent is the host's default, even one this build can't name.
        sideChats: [
          { agent: routeBot.bot.agent, pick: undefined },
          ...(agentChoices ?? [])
            .filter((agent) => agent !== routeBot.bot.agent)
            .map((agent) => ({ agent, pick: agent }))
        ].map(({ agent, pick }) => ({
          id: agent,
          label: t('bots.newAgentChat', 'New {{agent}} Chat', { agent: botAgentLabel(agent) }),
          renderIcon: () => <MobileAgentIcon agentId={agent} size={16} />,
          onPress: () => startSideChat(routeBot.bot.id, pick)
        }))
      }
    : null

  return {
    routeBot,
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
