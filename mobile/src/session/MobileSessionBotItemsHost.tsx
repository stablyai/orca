import { appendReturnedDraftText } from '../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { itemChatTarget } from '../bots/items/item-chat-target'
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
  useRef,
  type ComponentProps
} from 'react'
import { useSessionRouteRequest } from './use-session-route-request'
import { loadMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { BotDraftBackContext } from '../bots/settings/use-bot-draft-back'
import { MobileBotPanel } from '../bots/panel/MobileBotPanel'
import {
  botItemsPageKey,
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
import { hostStackHostRoute } from '../navigation/host-stack-navigation'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import { hostBotsKey } from '../bots/core/host-bots-read'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useOpenMobileSession } from './use-open-mobile-session'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { BotChatTreeActions } from '../bots/chat-tree/MobileBotChatTree'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import type { MobileGroupRoomTarget } from './native-chat/agent-session/mobile-group-member-room'
import { openBotItemWorker } from '../bots/items/bot-item-worker-open'
import type { BotChatTreeWorker } from '../../../src/shared/bots/chat-tree/bot-chat-tree'
import { useOpenMobileAutomations } from '../automations/use-open-mobile-automations'
import { PhoneConnectTripContext } from '../bots/connectors/use-phone-connect-trip'
import { MobileConnectSignInSheet } from '../bots/connectors/MobileConnectSignInSheet'
import { useMobileConnectSignIn } from './use-mobile-connect-sign-in'
import type { MobileSessionBotItemsHostController } from './mobile-session-bot-items-host-controller'

/** The bot's Items page as its session publishes it (see bot-items-page-host), and a Connect's sign-in
 *  sheet, which shows over the session once the page has gone. */
export function MobileSessionBotItemsHost({
  controller
}: {
  controller: MobileSessionBotItemsHostController
}) {
  const { routeBot, itemsOnPhone, openBotPanel } = controller.bot
  const { itemReturn, botDraftBack, closeActivityItem } = controller.fileActions
  const { canDockItems } = controller.screenLayout
  const { client, connState } = controller.connection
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
    openBotPanel,
    canDockItems,
    itemReturn,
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
  const openRoom = useCallback(({ groupId, threadId }: MobileGroupRoomTarget) => {
    const cur = actionsRef.current
    if (cur.hostId) {
      cur.hostRouter.push(botGroupRouteHref(cur.hostId, groupId, cur.executionHost, threadId))
    }
  }, [])
  const treeActions = useMemo<BotChatTreeActions>(
    () => ({
      openChat: (chat) => {
        const cur = actionsRef.current
        leaveBotItemsPage(cur.pageKey)
        openBotChatTab({ chatId: chat.chatId ?? null, home: chat.origin === 'home' }, cur)
      },
      // Another workspace opens over the page, so Back returns to it.
      openWorker: (worker) => {
        const cur = actionsRef.current
        openBotItemWorker(worker, {
          client: cur.client,
          loaded: [],
          open: (target: BotChatTreeWorker) => {
            const now = actionsRef.current
            if (!target.worktreeId || !now.hostId) {
              return
            }
            // A worker on another paired server is reachable only when the bot runs on the paired desktop.
            const workerHost = parseExecutionHostId(target.hostId)
            const host =
              workerHost?.kind === 'runtime' &&
              (now.executionHost ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
                ? workerHost.id
                : now.executionHost
            now.openMobileSession({
              hostId: now.hostId,
              worktreeId: target.worktreeId,
              ...(target.paneKey ? { paneKey: target.paneKey } : {}),
              ...(host && host !== LOCAL_EXECUTION_HOST_ID ? { executionHost: host } : {})
            })
          },
          room: openRoom,
          current: () => true,
          showToast: cur.showToast
        })
      }
    }),
    [openRoom]
  )
  // Its home workspace went with it, so the host's list is next, as after any removed workspace.
  const leaveDeletedBot = useCallback(() => {
    if (livePage.current !== pageKey) {
      return
    }
    leaveBotItemsPage(pageKey)
    if (hostId) {
      actionsRef.current.hostRouter.replace(hostStackHostRoute(hostId))
    }
  }, [hostId, pageKey])
  const home = useMemo(
    () => ({ folderPath: worktreePath, onDeleted: leaveDeletedBot }),
    [worktreePath, leaveDeletedBot]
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
  useEffect(() => {
    if (canDockItems) {
      actionsRef.current.itemReturn.endDockedItemChats()
    }
  }, [canDockItems])
  const onOpenItemChat = useCallback<ComponentProps<typeof MobileBotPanel>['onOpenItemChat']>(
    (item, chatId, from) => {
      const cur = actionsRef.current
      leaveBotItemsPage(cur.pageKey)
      const back = from && {
        only: 'only' in from && from.only === true,
        reopen: () => actionsRef.current.openBotPanel(from)
      }
      openBotChatTab(
        itemChatTarget(item, chatId),
        cur,
        back
          ? (chat) => {
              // The screen may have widened while opening, and Back would replace the docked editor.
              if (back.only || !actionsRef.current.canDockItems) {
                cur.itemReturn.rememberItemChat(chat, back)
              }
            }
          : undefined
      )
    },
    []
  )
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
        toast,
        current,
        ...options
      })
    },
    []
  )
  const online = connState === 'connected'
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
            online={online}
            hostName={hostName}
            hostId={hostId}
            executionHost={executionHost}
            worktreeId={worktreeId}
            hostKey={hostKey}
            listNeedsYou={routeBot.needsYou}
            treeActions={treeActions}
            onOpenRoom={openRoom}
            onOpenItemChat={onOpenItemChat}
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
    online,
    hostName,
    worktreeId,
    hostKey,
    treeActions,
    openRoom,
    onOpenItemChat,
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
      worktreeId={worktreeId}
      screencastSupported={controller.hostFeatures.browserScreencastSupported}
      hostSupport={controller.hostFeatures.browserHostSupport}
      onCancel={connectTrips.cancelSignIn}
    />
  )
}
