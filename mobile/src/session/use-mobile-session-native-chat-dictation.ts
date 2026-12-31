import type { MobileSessionGroups } from './mobile-session-groups'
import { readListedHostBots, subscribeHostBots } from '../bots/core/host-bot-store'
import { botHomeWorktreeId, hostBotsKey } from '../bots/core/host-bots-read'
import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { useRouteShown } from '../navigation/route-shown'
import { visibleSessionTerminals } from '../terminal/session/pane-layout/mobile-terminal-pane-layout'
import { useMobileSessionTerminalSubscriptionFoundation } from '../terminal/session/streaming/use-mobile-session-terminal-subscription-foundation'
import Constants from 'expo-constants'
import type { MobileSessionItemLink } from './mobile-session-item-target'
import { readRuntimeStatusProbe } from '../transport/connection/runtime-status-probe'
import { noteExplicitTerminalOpen } from '../terminal/session/streaming/mobile-terminal-stream-subscribe'
import { botItemsPageKey, useBotItemsPageInFront } from '../bots/items/bot-items-page-host'
import { useMobileScreenDictation } from './use-mobile-screen-dictation'
import { HOST_SESSION_ROUTE } from '../navigation/host-stack-navigation'
import {
  useWorkspaceExecutionHost,
  workspaceRouteHref
} from '../navigation/workspace-execution-host'
import { sessionTabPaneKey } from '#shared/remote-runtime/session-graph/session-tab-pane-key'
import { useMobileNativeChatController } from './native-chat/use-mobile-native-chat-controller'
import { holdsTerminalChat } from './native-chat/transcript/persistence/mobile-native-chat-transcript-cache'
import { useMobileNativeChatReadability } from './native-chat/transcript/viewport/use-mobile-native-chat-readability'
import { useMobileNativeChatInputLease } from './native-chat/composer/field/use-mobile-native-chat-input-lease'
import { useMobileNativeChatSendError } from './native-chat/composer/delivery/use-mobile-native-chat-send-error'
import { mobileNativeChatScopeKey } from './native-chat/conversation/mobile-native-chat-scope-key'
import { mobileNativeChatOverlayInputLockReason } from './native-chat/status/mobile-native-chat-overlay-lock-reason'
import { useMobileSendCompletionGeneration } from './use-mobile-send-completion-generation'
import { useMobileNativeChatTrackedAgent } from './native-chat/status/use-mobile-native-chat-agent-restart'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import { withMobileNativeChatAgentPresence } from './native-chat/status/mobile-native-chat-agent-exit-controller'
import { useHostAgentExitResumePrompt } from '../terminal/session/agent-exit/use-host-agent-exit-resume-prompt'
import { useMobileTerminalLastAgent } from '../terminal/session/agent-exit/use-mobile-terminal-last-agent'

export function useMobileSessionNativeChatDictation(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'terminalState'
    | 'diffNotes'
    | 'sheets'
    | 'dictationSettings'
    | 'connectionRefs'
    | 'panes'
    | 'streams'
    | 'selection'
    | 'liveInput'
    | 'hostFeatures'
    | 'feedback'
  >,
  paneTerminalHandles: readonly string[],
  sendLiveTerminalInput: (handle: string, bytes: string) => Promise<boolean>,
  itemLink?: MobileSessionItemLink
) {
  const { hostId, worktreeId } = scope.route
  const { client, pairedHostClient, connState } = scope.connection
  const { agentSessionHostSupport } = scope.hostFeatures
  const { activeHandle, activeSessionTabId } = scope.tabState
  const { diffComments, diffCommentsRef } = scope.diffNotes
  const { deviceTokenRef } = scope.connectionRefs
  const { activeHandleRef, activeSessionTab } = scope.selection
  const { showToast } = scope.feedback
  const { resetLiveInputFocus } = scope.liveInput
  const handleSelectTerminalView = useCallback((tabId: string) => {
    const t = scope.tabState.sessionTabsRef.current.find((entry) => entry.id === tabId)
    const fb =
      tabId === scope.tabState.activeSessionTabIdRef.current ? activeHandleRef.current : null
    const h = t?.type === 'terminal' && typeof t.terminal === 'string' ? t.terminal : fb
    if (h) {
      noteExplicitTerminalOpen({ ...scope, nativeChat, subscriptions }, h, { intent: 'user' })
    }
  }, [])
  const nativeChatScopeKey = mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
  const nativeChatSendError = useMobileNativeChatSendError({
    scopeKey: nativeChatScopeKey,
    showToast
  })
  const nativeChatReadability = useMobileNativeChatReadability(client, worktreeId)
  // Rows held here were read once, so their chat draws before the computer says it can still be.
  const nativeChatTranscriptIsLocalReadable =
    nativeChatReadability ?? holdsTerminalChat(hostId, worktreeId, activeSessionTab)
  const {
    ready: nativeChatInputLeaseReady,
    readyRef: nativeChatInputLeaseReadyRef,
    lockReason: nativeChatInputLockReason,
    markReady: markNativeChatInputLeaseReady,
    clear: clearNativeChatInputLease
  } = useMobileNativeChatInputLease({
    activeHandle,
    connected: connState === 'connected'
  })
  const runtimeProbe = client ? readRuntimeStatusProbe(client) : null
  const executionHost = useWorkspaceExecutionHost()
  const botHost = scope.route.isFolderWorkspaceRoute ? hostBotsKey(hostId, executionHost) : null
  const botChat = useSyncExternalStore(
    subscribeHostBots,
    () =>
      botHost !== null &&
      readListedHostBots(botHost).some((bot) => botHomeWorktreeId(bot) === worktreeId),
    () => false
  )
  const baseNativeChatController = useMobileNativeChatController({
    botChat,
    itemLink,
    client,
    pairedHostClient,
    hostId,
    worktreeId,
    activeSessionTab,
    activeSessionTabId,
    activeHandleRef,
    deviceTokenRef,
    nativeChatTranscriptIsLocalReadable,
    nativeChatInputLeaseReady,
    connState,
    agentSessionHostSupport,
    hostCapabilities: runtimeProbe?.capabilities ?? null,
    hostAppVersion: runtimeProbe?.appVersion ?? null,
    clientAppVersion: Constants.expoConfig?.version ?? null,
    onSelectTerminalView: handleSelectTerminalView,
    onSendError: nativeChatSendError.show,
    onQueuedEditNotice: showToast,
    onSendResolved: nativeChatSendError.clear
  })
  const { toggleTabChatView, showNativeChat, showNativeChatRef } = baseNativeChatController
  const agentStatus = activeSessionTab?.type === 'terminal' ? activeSessionTab.agentStatus : null
  const terminalAgent = useMobileTerminalLastAgent(
    activeSessionTab?.type === 'terminal' ? activeHandle : null,
    baseNativeChatController.nativeChatAgent ?? agentStatus?.agentType ?? null
  )
  const agentExitResumePrompt = useHostAgentExitResumePrompt(hostId, client, connState)
  // The terminal view of an agent's tab watches it too, to offer it back once it exits.
  const terminalAgentWatched = !showNativeChat && agentExitResumePrompt ? terminalAgent : null
  const nativeChatAgentPresence = useMobileNativeChatTrackedAgent({
    client,
    agent: terminalAgent,
    terminal: activeSessionTab?.type === 'terminal' ? activeHandle : null,
    active: (showNativeChat || terminalAgentWatched !== null) && connState === 'connected',
    statusKey: `${agentStatus?.state ?? ''}:${agentStatus?.providerSession?.id ?? ''}`,
    sessionId: resolveMobileNativeChatSessionId(activeSessionTab)
  })
  const nativeChatController = useMemo(
    () => withMobileNativeChatAgentPresence(baseNativeChatController, nativeChatAgentPresence),
    [baseNativeChatController, nativeChatAgentPresence]
  )
  nativeChatSendError.bannerMountedRef.current = showNativeChat
  nativeChatSendError.keepWhile(nativeChatController.nativeChatCommandRefusalCauses)
  const nativeChatOverlayInputLockReason = mobileNativeChatOverlayInputLockReason(
    activeSessionTab,
    connState,
    nativeChatInputLockReason,
    nativeChatAgentPresence.presence.exit !== null
  )
  const routeKey = nativeChatScopeKey ?? `${hostId}\0${worktreeId}`
  const getSendCompletionGeneration = useMobileSendCompletionGeneration({
    onBlur: resetLiveInputFocus,
    surfaceKey: JSON.stringify([routeKey, activeHandle, showNativeChat])
  })

  const paneKey = sessionTabPaneKey(activeSessionTab)
  // Its agent's Items page shows over it; an item's comment there dictates with this screen's mic.
  const itemsInFront = useBotItemsPageInFront(
    botItemsPageKey(hostId, worktreeId, executionHost, scope.sheets.botItemsPageSlot)
  )
  const dictationControls = useMobileScreenDictation(
    {
      hostId,
      worktreeId,
      router: scope.route.router,
      client,
      connState,
      activeHandle,
      activeHandleRef,
      dictationRouteContextRef: scope.liveInput.dictationRouteContextRef,
      flushPendingLiveInputBeforeExternalSend:
        scope.liveInput.flushPendingLiveInputBeforeExternalSend,
      canSend: scope.liveInput.canSend,
      showToast,
      ...scope.dictationSettings
    },
    nativeChatController,
    sendLiveTerminalInput,
    {
      key: JSON.stringify([hostId, executionHost ?? null, worktreeId]),
      name: HOST_SESSION_ROUTE,
      title: activeSessionTab?.title ?? '',
      paneKey,
      href: workspaceRouteHref(
        `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}${paneKey ? `?paneKey=${encodeURIComponent(paneKey)}` : ''}`,
        executionHost
      )
    },
    itemsInFront
  )

  useEffect(() => {
    diffCommentsRef.current = diffComments
  }, [diffComments])
  const nativeChat = {
    nativeChatScopeKey,
    nativeChatSendError,
    nativeChatReadability,
    nativeChatTranscriptIsLocalReadable,
    nativeChatInputLeaseReady,
    nativeChatInputLeaseReadyRef,
    nativeChatInputLockReason,
    nativeChatOverlayInputLockReason,
    markNativeChatInputLeaseReady,
    clearNativeChatInputLease,
    nativeChatController,
    getSendCompletionGeneration,
    toggleTabChatView,
    showNativeChat,
    showNativeChatRef,
    terminalAgentWatched
  }
  const routeShown = useRouteShown()
  const visibleTerminalHandles = visibleSessionTerminals(paneTerminalHandles, {
    showNativeChat,
    activeHandle,
    routeShown
  })
  const { visibleTerminalHandlesRef, routeShownRef } = scope.panes
  // The one writer of both refs per commit.
  useLayoutEffect(() => {
    routeShownRef.current = routeShown
    visibleTerminalHandlesRef.current = visibleTerminalHandles
  })
  const subscriptions = useMobileSessionTerminalSubscriptionFoundation({
    route: scope.route,
    terminalState: scope.terminalState,
    panes: scope.panes,
    streams: scope.streams,
    selection: scope.selection,
    nativeChat
  })
  return { nativeChat, dictationControls, visiblePanes: { visibleTerminalHandles }, subscriptions }
}
