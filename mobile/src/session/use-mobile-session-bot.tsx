import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import {
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../../src/shared/bot-runtime-capabilities'
import { botItemUidOfPaneKey } from '../../../src/shared/bots/bot-notification-pane-keys'
import type { BotPanelOpen } from '../bots/MobileBotPanel'
import {
  botItemsPageKey,
  botItemsPageOpenParam,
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
import { hostBotsKey } from '../bots/host-bots-read'
import { botAgentLabel, botStatusFromDots } from '../bots/mobile-bot-sheet-copy'
import { useRouteBot } from '../bots/use-route-bot'
import { useNow } from '../hooks/use-now'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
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
import { useSessionRouteRequest } from './use-session-route-request'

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
    showCreateTabDrawer,
    canDockPanel,
    activePanel,
    setActivePanel,
    handlePanelTap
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
  const published = useBotItemsPagePublished(
    botItemsPageKey(hostId ?? '', worktreeId, executionHost)
  )
  const waiting = useRef<BotPanelOpen | null>(null)
  const opener = useRef({
    refreshRouteBot,
    canDockPanel,
    setActivePanel,
    handlePanelTap,
    published
  })
  useEffect(() => {
    opener.current = { refreshRouteBot, canDockPanel, setActivePanel, handlePanelTap, published }
  })
  // Stable, so the chat's cards and chips that hold it don't redraw with each session render.
  const openBotPanel = useCallback((open: BotPanelOpen) => {
    const now = opener.current
    now.refreshRouteBot?.()
    if (now.canDockPanel) {
      setBotPanel(open)
      now.setActivePanel('items')
    } else if (now.published) {
      now.handlePanelTap('items', { at: botItemsPageOpenParam(open) })
    } else {
      waiting.current = open
    }
  }, [])
  useEffect(() => {
    const open = waiting.current
    if (open && published) {
      waiting.current = null
      openBotPanel(open)
    }
  }, [published, openBotPanel])
  // The page reads the bot's requests as it opens, so the push's request needs no route read.
  const accessId = access && itemsOnPhone ? access.requestId : null
  useEffect(() => {
    if (accessId && access) {
      access.reviewed()
      openBotPanel({ access: accessId })
    }
  }, [accessId, access, openBotPanel])
  // An item question's push opens its page once the bot is read.
  const paneRequest = useSessionRouteRequest('paneKey')
  const openedPaneRequest = useRef<typeof paneRequest>(null)
  useEffect(() => {
    const itemUid = botItemUidOfPaneKey(paneRequest?.value)
    if (itemUid && itemsOnPhone && openedPaneRequest.current !== paneRequest) {
      openedPaneRequest.current = paneRequest
      openBotPanel({ item: itemUid })
    }
  }, [paneRequest, itemsOnPhone, openBotPanel])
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
  const routeBotId = routeBot?.bot.id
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
    botNewTabActions,
    confirmingHomeChat,
    setConfirmingHomeChat,
    startNewHomeChat
  }
}
