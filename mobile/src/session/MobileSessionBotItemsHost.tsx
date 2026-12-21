import { appendReturnedDraftText } from '../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { itemChatTarget } from '../bots/items/item-chat-target'
import { openBotChatTab } from './bot-chat-tab-open'
import { setMobileNativeChatDraftText } from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './native-chat/conversation/mobile-native-chat-scope-key'
import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { useSessionRouteRequest } from './use-session-route-request'
import { loadMobileNativeChatDrafts } from './native-chat/composer/drafts/mobile-native-chat-draft-persistence'
import { MobileBotPanel } from '../bots/MobileBotPanel'
import {
  botItemsPageKey,
  createBotItemsPageGuard,
  leaveBotItemsPage,
  usePublishBotItemsPage,
  type BotItemsPageHost
} from '../bots/bot-items-page-host'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { useMobileDictationLive } from '../dictation/use-mobile-dictation-live'
import { MobileNativeChatDictationPreviewContext } from './native-chat/composer/dictation/mobile-native-chat-dictation-preview-context'
import { BotItemCommentMicContext } from '../bots/items/bot-item-comment-mic'
import { openBotItemFile } from '../bots/items/bot-item-file-open'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { useRouteHandoff } from '../navigation/route-handoff'
import { hostStackHostRoute } from '../navigation/host-stack-navigation'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import type { MobileSessionController } from './use-mobile-session-controller'
import { hostBotsKey } from '../bots/host-bots-read'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useOpenMobileSession } from './use-open-mobile-session'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { BotChatTreeActions } from '../bots/MobileBotChatTree'
import { openBotItemWorker } from '../bots/items/bot-item-worker-open'
import type { MobileResolvedSessionHost } from './native-chat/agent-session/mobile-paired-server-redirect'
import { useRpcClientContext } from '../transport/connection/rpc-client-context'
import type { BotChatTreeWorker } from '../../../src/shared/bots/bot-chat-tree'
import { useOpenMobileAutomations } from '../automations/use-open-mobile-automations'
import { PhoneConnectTripContext } from '../bots/connectors/use-phone-connect-trip'
import { MobileConnectSignInSheet } from '../bots/connectors/MobileConnectSignInSheet'
import { useMobileConnectSignIn } from './use-mobile-connect-sign-in'

/** The bot's Items page as its session publishes it (see bot-items-page-host), and a Connect's sign-in
 *  sheet, which shows over the session once the page has gone. */
export function MobileSessionBotItemsHost({ controller }: { controller: MobileSessionController }) {
  const {
    routeBot,
    client,
    showToast,
    nativeChatController,
    hostId,
    worktreeId,
    worktreePath,
    sessionTabs,
    activeSessionTabId,
    switchSessionTab,
    openNativeSession,
    itemsOnPhone,
    connState,
    dictation,
    botItemsPageSlot,
    chatDictationPreview
  } = controller
  const server = useContext(WorkspaceServerContext)
  const router = useWorkspaceRouteHandoff()
  const hostRouter = useRouteHandoff()
  const t = useMobileTranslation()
  const executionHost = useWorkspaceExecutionHost()
  const rpcClients = useRpcClientContext()
  const openMobileSession = useOpenMobileSession()
  const openMobileAutomations = useOpenMobileAutomations()
  // An item's comment box dictates with this screen's one dictation, as its chat composers do.
  const dictationLive = useMobileDictationLive(dictation, controller.cancelDictation, hostId ?? '')
  const { dictationEnabled, dictationMode, handleDictationToggle } = controller
  const { handleDictationPressIn, handleDictationPressOut } = controller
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
  const activePanel = controller.activePanel
  const panelVisit = useMemo(() => [pageKey, activePanel], [pageKey, activePanel])
  const latest = {
    panelVisit,
    client,
    hostId,
    worktreeId,
    executionHost,
    homeChatId,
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
    pageKey,
    getAllClients: rpcClients.getAllClients
  }
  const actionsRef = useRef(latest)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    actionsRef.current = latest
    return () => {
      mountedRef.current = false
    }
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
  const treeActions = useMemo<BotChatTreeActions>(
    () => ({
      openChat: (chat) => {
        const cur = actionsRef.current
        leaveBotItemsPage(cur.pageKey)
        openBotChatTab(
          { chatId: chat.chatId ?? null, home: chat.origin === 'home' },
          {
            homeChatId: cur.homeChatId,
            sessionTabs: cur.sessionTabs,
            activeSessionTabId: cur.activeSessionTabId,
            switchSessionTab: cur.switchSessionTab,
            openNativeSession: cur.openNativeSession,
            worktreeId: cur.worktreeId
          }
        )
      },
      // Another workspace opens over the page, so Back returns to it.
      openWorker: (worker, resolvedHost?: MobileResolvedSessionHost) => {
        const cur = actionsRef.current
        const openResolved = (target: BotChatTreeWorker, resolved?: MobileResolvedSessionHost) => {
          const now = actionsRef.current
          if (!target.worktreeId || !now.hostId) {
            return
          }
          const workerHost = resolved ? null : parseExecutionHostId(target.hostId)
          const executionHost = resolved
            ? resolved.executionHost
            : workerHost?.kind === 'runtime' &&
                (now.executionHost ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
              ? workerHost.id
              : now.executionHost
          now.openMobileSession({
            hostId: resolved?.hostId ?? now.hostId,
            ...resolved,
            worktreeId: target.worktreeId,
            ...(target.paneKey ? { paneKey: target.paneKey } : {}),
            ...(executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID ? { executionHost } : {})
          })
        }
        if (resolvedHost && worker.worktreeId) {
          openResolved(worker, resolvedHost)
          return
        }
        const current = () => mountedRef.current && actionsRef.current.panelVisit === cur.panelVisit
        openBotItemWorker(worker, {
          client: cur.client,
          loaded: [],
          open: openResolved,
          current: createBotItemsPageGuard(cur.pageKey, current),
          showToast: cur.showToast,
          ...(cur.hostId
            ? {
                hostContext: {
                  hostId: cur.hostId,
                  executionHost: cur.executionHost,
                  getAllClients: cur.getAllClients
                }
              }
            : {})
        })
      }
    }),
    []
  )
  // Its home workspace went with it, so the host's list is next, as after any removed workspace.
  const leaveDeletedBot = useCallback(() => {
    const cur = actionsRef.current
    leaveBotItemsPage(cur.pageKey)
    if (cur.hostId) {
      cur.hostRouter.replace(hostStackHostRoute(cur.hostId))
    }
  }, [])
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
  const onOpenItemChat = useCallback(
    (item: Parameters<typeof itemChatTarget>[0], chatId?: string) => {
      const cur = actionsRef.current
      leaveBotItemsPage(cur.pageKey)
      openBotChatTab(itemChatTarget(item, chatId), {
        homeChatId: cur.homeChatId,
        sessionTabs: cur.sessionTabs,
        activeSessionTabId: cur.activeSessionTabId,
        switchSessionTab: cur.switchSessionTab,
        openNativeSession: cur.openNativeSession,
        worktreeId: cur.worktreeId
      })
    },
    []
  )
  const onOpenFile = useCallback(
    (path: string, toast: (message: string) => void, current: () => boolean) => {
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
        t: cur.t,
        toast,
        current
      })
    },
    []
  )
  const online = connState === 'connected'
  const hostName =
    (server ? server.name : controller.hostName) || t('bots.items.thisComputer', 'The computer')
  const hostKey = hostId ? hostBotsKey(hostId, executionHost) : ''
  // Drawn by the page, inside this session's dictation and Connect trips; memoized so unrelated session renders do not republish.
  const page = useMemo<BotItemsPageHost | null>(() => {
    if (!routeBot || !itemsOnPhone || !hostId) {
      return null
    }
    return ({ open, close, docked, shown }) => {
      const panel = (
        <PhoneConnectTripContext.Provider value={connectTrips}>
          <MobileBotPanel
            open={open}
            onClose={close}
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
              {panel}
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
    client,
    online,
    hostName,
    worktreeId,
    hostKey,
    treeActions,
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
      screencastSupported={controller.browserScreencastSupported}
      hostSupport={controller.browserHostSupport}
      onCancel={connectTrips.cancelSignIn}
    />
  )
}
