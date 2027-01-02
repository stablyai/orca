import { appendReturnedDraftText } from '../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import type { BotChatTarget } from '../bots/items/item-chat-target'
import { openBotChatTab } from './bot-chat-tab-open'
import { setMobileNativeChatDraftText } from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './native-chat/conversation/mobile-native-chat-scope-key'
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { useSessionRouteRequest } from './use-session-route-request'
import { loadMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { BotDraftBackContext } from '../bots/settings/use-bot-draft-back'
import { MobileBotPanel } from '../bots/panel/MobileBotPanel'
import {
  botItemsPageKey,
  isBotItemsPageInFront,
  leaveBotItemsPage,
  usePublishBotItemsPage,
  type BotItemsPageHost
} from '../bots/items/bot-items-page-host'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { useMobileDictationLive } from '../dictation/use-mobile-dictation-live'
import { MobileNativeChatDictationPreviewContext } from './native-chat/composer/dictation/mobile-native-chat-dictation-preview-context'
import { BotItemCommentMicContext } from '../bots/items/bot-item-comment-mic'
import { openBotItemFile, type OpenBotItemFileOptions } from '../bots/items/bot-item-file-open'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { useRouteHandoff } from '../navigation/route-handoff'
import { botCopiesLeft } from '../bots/bot-cleanup-warning'
import { hostStackHostRoute } from '../navigation/host-stack-navigation'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import { hostBotsKey } from '../bots/core/host-bots-read'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useOpenMobileSession } from './use-open-mobile-session'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import type { MobileGroupRoomTarget } from './native-chat/agent-session/mobile-group-member-room'
import { useOpenMobileAutomations } from '../automations/use-open-mobile-automations'
import { PhoneConnectTripContext } from '../bots/connectors/use-phone-connect-trip'
import { MobileConnectSignInSheet } from '../bots/connectors/MobileConnectSignInSheet'
import { useMobileConnectSignIn } from './use-mobile-connect-sign-in'
import type { MobileSessionBotItemsHostController } from './mobile-session-bot-items-host-controller'
import { failToast } from '../components/feedback/fail-toast'

/** The bot's Items page as its session publishes it (see bot-items-page-host), and a Connect's sign-in
 *  sheet, which shows over the session once the page has gone. */
export function MobileSessionBotItemsHost({
  controller
}: {
  controller: MobileSessionBotItemsHostController
}) {
  const { routeBot, itemsOnPhone } = controller.bot
  const { botDraftBack, closeActivityItem } = controller.fileActions
  const { client, connState, presentedConnState } = controller.connection
  const { showToast } = controller.feedback
  const { hostName: controllerHostName } = controller.hostDetails
  const { nativeChatController } = controller.nativeChat
  const { hostId, worktreeId } = controller.route
  const { worktreePath } = controller.workspace
  const { sessionTabs, activeSessionTabId } = controller.tabState
  const { switchSessionTab } = controller.tabSwitching
  const { openNativeSession } = controller.nativeSessions
  const { dictation, chatDictationPreview } = controller.dictationControls
  const { botItemsPageSlot } = controller.sheets
  const server = useContext(WorkspaceServerContext)
  const router = useWorkspaceRouteHandoff()
  const hostRouter = useRouteHandoff()
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const openMobileSession = useOpenMobileSession()
  const openMobileAutomations = useOpenMobileAutomations()
  // An item's comment box dictates with this screen's one dictation, as its chat composers do.
  const dictationLive = useMobileDictationLive(
    dictation,
    controller.dictationControls.cancelDictation,
    hostId ?? ''
  )
  const { dictationEnabled, dictationMode } = controller.dictationSettings
  const { handleDictationToggle } = controller.dictationControls
  const { handleDictationPressIn, handleDictationPressOut } = controller.dictationControls
  const { isStarting, isRecording, isProcessing } = dictation
  const mic = useMemo(
    () => ({
      onMicPress: dictationEnabled ? handleDictationToggle : undefined,
      micActive: isStarting || isRecording,
      micStarting: isStarting,
      micProcessing: isProcessing,
      dictationMode,
      onMicPressIn: handleDictationPressIn,
      onMicPressOut: handleDictationPressOut
    }),
    [
      dictationEnabled,
      dictationMode,
      handleDictationPressIn,
      handleDictationPressOut,
      handleDictationToggle,
      isProcessing,
      isRecording,
      isStarting
    ]
  )
  const homeChatId = routeBot?.bot.chatSessionId
  const homeTab = homeChatId
    ? sessionTabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === homeChatId)
    : undefined
  const pageKey = botItemsPageKey(hostId ?? '', worktreeId, executionHost, botItemsPageSlot)
  const latest = {
    client,
    hostId,
    worktreeId,
    executionHost,
    routeBot,
    homeTab,
    sessionTabs,
    activeSessionTabId,
    switchSessionTab,
    openNativeSession,
    showToast,
    router,
    hostRouter,
    t,
    openMobileSession,
    openMobileAutomations,
    nativeChatController,
    closeActivityItem,
    pageKey
  }
  const actionsRef = useRef(latest)
  const livePage = useRef<string | null>(pageKey)
  useEffect(() => {
    livePage.current = pageKey
    return () => {
      livePage.current = null
    }
  }, [pageKey])
  useLayoutEffect(() => {
    actionsRef.current = latest
  })
  // What acts on this session (a chat tab, a draft, a sign-in) leaves a pushed page first; docked, it shows beside.
  const closePanel = useCallback(() => leaveBotItemsPage(actionsRef.current.pageKey), [])
  const hasHomeTab = Boolean(homeTab && hostId)
  const startSuggestion = useMemo(
    () =>
      hasHomeTab
        ? (ask: string) => {
            const cur = actionsRef.current
            if (!cur.homeTab || !cur.hostId) {
              return
            }
            leaveBotItemsPage(cur.pageKey)
            // The Home Chat's own draft, as the desktop does, whichever chat is showing.
            const scope = mobileNativeChatScopeKey(cur.hostId, cur.worktreeId, cur.homeTab.id)
            if (scope) {
              setMobileNativeChatDraftText(scope, (current) =>
                appendReturnedDraftText(current, ask)
              )
            }
            if (cur.activeSessionTabId !== cur.homeTab.id) {
              cur.switchSessionTab(cur.homeTab)
            }
          }
        : null,
    [hasHomeTab]
  )
  // An opener's draft (Update from Import) waits for the Home Chat's tab and its saved draft, then is spent.
  const homeDraft = useSessionRouteRequest('homeDraft')
  const appliedHomeDraft = useRef<typeof homeDraft>(null)
  const askHomeDraft = useEffectEvent((request: NonNullable<typeof homeDraft>) => {
    if (appliedHomeDraft.current !== request) {
      appliedHomeDraft.current = request
      startSuggestion?.(request.value)
    }
  })
  const homeTabId = homeTab?.id
  useEffect(() => {
    if (!homeDraft?.value || !homeTabId || !hostId || appliedHomeDraft.current === homeDraft) {
      return
    }
    let live = true
    // A write before the saved draft is in outranks it, losing what the owner typed; theirs wins.
    void loadMobileNativeChatDrafts(hostId, worktreeId).then((loaded) => {
      if (live && loaded) {
        askHomeDraft(homeDraft)
      }
    })
    return () => {
      live = false
    }
  }, [homeDraft, homeTabId, hostId, worktreeId])
  const { connectTrips, signInTrip, signInTab } = useMobileConnectSignIn(controller, closePanel)
  const openRoom = useCallback(
    ({ groupId, threadId }: MobileGroupRoomTarget, directHostId?: string) => {
      const cur = actionsRef.current
      if (cur.hostId) {
        cur.hostRouter.push(
          botGroupRouteHref(
            directHostId ?? cur.hostId,
            groupId,
            directHostId ? undefined : cur.executionHost,
            threadId
          )
        )
      }
    },
    []
  )
  // Docked, a chat shows beside Items. Pushed, it opens over them, so Back finds them as they were left.
  const openChatBeside = useCallback((chat: BotChatTarget) => {
    openBotChatTab(chat, actionsRef.current)
  }, [])
  const openChatOver = useCallback((chat: BotChatTarget) => {
    const cur = actionsRef.current
    const sessionId = (chat.home ? cur.routeBot?.bot.chatSessionId : null) ?? chat.chatId
    if (!cur.hostId || !sessionId) {
      // A Home Chat that never started has no id to open until its host starts one, in this session.
      leaveBotItemsPage(cur.pageKey)
      openBotChatTab(chat, cur)
      return
    }
    cur.openMobileSession({
      hostId: cur.hostId,
      executionHost: cur.executionHost,
      worktreeId: cur.worktreeId,
      name: cur.routeBot?.bot.name,
      paneKey: chatPaneKey(sessionId)
    })
  }, [])
  // Its home workspace went with it, so the host's list is next, as after any removed workspace.
  const leaveDeletedBot = useCallback(() => {
    // A pushed Settings page can outlive the session that published it.
    const current = livePage.current === pageKey
    if (current || isBotItemsPageInFront(pageKey)) {
      leaveBotItemsPage(pageKey)
    }
    if (current && hostId) {
      actionsRef.current.hostRouter.replace(hostStackHostRoute(hostId))
    }
  }, [hostId, pageKey])
  const home = useMemo(
    () => ({
      folderPath: worktreePath,
      onDeleted: leaveDeletedBot,
      tellOnList: (message: string) => hostId && botCopiesLeft.remember(hostId, message)
    }),
    [hostId, worktreePath, leaveDeletedBot]
  )
  const showNativeChat = nativeChatController.showNativeChat
  const newAutomation = useMemo(
    () =>
      showNativeChat
        ? () => {
            const cur = actionsRef.current
            leaveBotItemsPage(cur.pageKey)
            // The desktop's "New automation" draft, into the bot's chat where automations are made.
            cur.nativeChatController.setChatComposerText((current) =>
              current.trim()
                ? current
                : cur.t('bots.automations.newDraft', 'Set up an automation that ')
            )
          }
        : null,
    [showNativeChat]
  )
  const viewRuns = useCallback((automationId: string) => {
    const cur = actionsRef.current
    if (!cur.hostId) {
      return
    }
    cur.openMobileAutomations(cur.hostId, {
      automation: automationId,
      ...(cur.executionHost && cur.executionHost !== LOCAL_EXECUTION_HOST_ID
        ? { server: cur.executionHost }
        : {})
    })
  }, [])
  const onOpenFile = useCallback(
    (
      path: string,
      toast: (message: string) => void,
      current: () => boolean,
      options?: OpenBotItemFileOptions
    ) => {
      const cur = actionsRef.current
      if (!cur.hostId) {
        return
      }
      openBotItemFile({
        path,
        router: cur.router,
        client: cur.client,
        hostId: cur.hostId,
        executionHost: cur.executionHost,
        worktreeId: cur.worktreeId,
        shareViewer: cur.routeBot?.bot.shareViewer,
        t: cur.t,
        toast: (message) => failToast(toast, message),
        current,
        ...options
      })
    },
    []
  )
  const connected = connState === 'connected'
  // A drop the link heals by itself dims nothing and takes no field away.
  const online = connected || presentedConnState === 'connected'
  const hostName =
    (server ? server.name : controllerHostName) || t('bots.items.thisComputer', 'The computer')
  const hostKey = hostId ? hostBotsKey(hostId, executionHost) : ''
  // Drawn by the page, inside this session's dictation and Connect trips; memoized so unrelated session renders do not republish.
  const page = useMemo<BotItemsPageHost | null>(() => {
    if (!routeBot || !itemsOnPhone || !hostId) {
      return null
    }
    return ({ open, close, docked, shown }) => {
      const onClose =
        'item' in open && open.only
          ? () => actionsRef.current.closeActivityItem(closePanel, close)
          : close
      const panel = (
        <PhoneConnectTripContext.Provider value={connectTrips}>
          <MobileBotPanel
            open={open}
            onClose={onClose}
            docked={docked}
            shown={shown}
            routeBot={routeBot}
            client={client}
            connected={connected}
            online={online}
            hostName={hostName}
            hostId={hostId}
            executionHost={executionHost}
            worktreeId={worktreeId}
            hostKey={hostKey}
            listNeedsYou={routeBot.needsYou}
            onOpenChat={docked ? openChatBeside : openChatOver}
            onOpenSession={openMobileSession}
            onOpenRoom={openRoom}
            onOpenFile={onOpenFile}
            onStartSuggestion={startSuggestion}
            onNewAutomation={newAutomation}
            home={home}
            onAskInChat={startSuggestion}
            onViewRuns={viewRuns}
          />
        </PhoneConnectTripContext.Provider>
      )
      // Pushed or docked, the session stays mounted, and its mic serves an item's comment.
      return (
        <MobileDictationLiveContext.Provider value={dictationLive}>
          <MobileNativeChatDictationPreviewContext.Provider value={chatDictationPreview}>
            <BotItemCommentMicContext.Provider value={mic}>
              <BotDraftBackContext.Provider value={docked ? botDraftBack : null}>
                {panel}
              </BotDraftBackContext.Provider>
            </BotItemCommentMicContext.Provider>
          </MobileNativeChatDictationPreviewContext.Provider>
        </MobileDictationLiveContext.Provider>
      )
    }
  }, [
    routeBot,
    itemsOnPhone,
    hostId,
    executionHost,
    connectTrips,
    botDraftBack,
    closePanel,
    client,
    connected,
    online,
    hostName,
    worktreeId,
    hostKey,
    openChatBeside,
    openChatOver,
    openMobileSession,
    openRoom,
    onOpenFile,
    startSuggestion,
    newAutomation,
    home,
    viewRuns,
    dictationLive,
    chatDictationPreview,
    mic
  ])
  usePublishBotItemsPage(pageKey, page)
  return (
    <MobileConnectSignInSheet
      tab={signInTab}
      source={signInTrip?.source ?? 'linear'}
      client={client}
      connState={connState}
      presentedConnState={presentedConnState}
      hostName={controllerHostName}
      worktreeId={worktreeId}
      screencastSupported={controller.hostFeatures.browserScreencastSupported}
      hostSupport={controller.hostFeatures.browserHostSupport}
      onCancel={connectTrips.cancelSignIn}
    />
  )
}
