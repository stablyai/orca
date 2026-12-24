import { readListedHostBots, subscribeHostBots } from '../bots/core/host-bot-store'
import { botHomeWorktreeId, hostBotsKey } from '../bots/core/host-bots-read'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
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
import { sessionTabPaneKey } from '../../../src/shared/remote-runtime/session-graph/session-tab-pane-key'
import { useMobileNativeChatController } from './native-chat/use-mobile-native-chat-controller'
import { useMobileNativeChatReadability } from './native-chat/transcript/viewport/use-mobile-native-chat-readability'
import { useMobileNativeChatInputLease } from './native-chat/composer/field/use-mobile-native-chat-input-lease'
import { useMobileNativeChatSendError } from './native-chat/composer/delivery/use-mobile-native-chat-send-error'
import { mobileNativeChatScopeKey } from './native-chat/conversation/mobile-native-chat-scope-key'
import { mobileNativeChatOverlayInputLockReason } from './native-chat/status/mobile-native-chat-overlay-lock-reason'
import { useMobileSendCompletionGeneration } from './use-mobile-send-completion-generation'
import { useMobileNativeChatTrackedAgent } from './native-chat/status/use-mobile-native-chat-agent-restart'
import { resolveMobileNativeChatSessionId } from './native-chat/conversation/mobile-native-chat-eligibility'
import { withMobileNativeChatAgentPresence } from './native-chat/status/mobile-native-chat-agent-exit-controller'
import type { MobileSessionFeedbackCapabilitiesModel } from './use-mobile-session-feedback-capabilities'
import { useHostAgentExitResumePrompt } from '../terminal/session/agent-exit/use-host-agent-exit-resume-prompt'
import { useMobileTerminalLastAgent } from '../terminal/session/agent-exit/use-mobile-terminal-last-agent'
import type { MobileScreenDictationScope } from './mobile-screen-dictation-scope'

// noteExplicitTerminalOpen also reads fields later hooks assign to this object; naming those here would make the types circular.
type MobileSessionNativeChatDictationScope = Pick<
  MobileSessionFeedbackCapabilitiesModel,
  | 'hostId'
  | 'worktreeId'
  | 'client'
  | 'pairedHostClient'
  | 'connState'
  | 'agentSessionHostSupport'
  | 'activeHandle'
  | 'activeSessionTabId'
  | 'diffComments'
  | 'diffCommentsRef'
  | 'deviceTokenRef'
  | 'activeHandleRef'
  | 'activeSessionTab'
  | 'showToast'
  | 'resetLiveInputFocus'
  | 'sessionTabsRef'
  | 'activeSessionTabIdRef'
  | 'isFolderWorkspaceRoute'
  | 'botItemsPageSlot'
  | 'clientId'
  | 'clientRef'
  | 'viewportRef'
  | 'terminalUnsubsRef'
  | 'subscribingHandlesRef'
  | 'leaseOnlyHandlesRef'
  | 'subscribeSeqRef'
  | 'explicitOpenHandlesRef'
  | 'getTerminalPaneViewport'
  | 'visibleTerminalHandlesRef'
  | 'pendingSelectionRef'
> &
  MobileScreenDictationScope

export function useMobileSessionNativeChatDictation(
  scope: MobileSessionNativeChatDictationScope,
  sendLiveTerminalInput: (handle: string, bytes: string) => Promise<boolean>,
  itemLink?: MobileSessionItemLink
) {
  const {
    hostId,
    worktreeId,
    client,
    pairedHostClient,
    connState,
    agentSessionHostSupport,
    activeHandle,
    activeSessionTabId,
    diffComments,
    diffCommentsRef,
    deviceTokenRef,
    activeHandleRef,
    activeSessionTab,
    showToast,
    resetLiveInputFocus
  } = scope
  const handleSelectTerminalView = useCallback((tabId: string) => {
    const t = scope.sessionTabsRef.current.find((entry) => entry.id === tabId)
    const fb = tabId === scope.activeSessionTabIdRef.current ? activeHandleRef.current : null
    const h = t?.type === 'terminal' && typeof t.terminal === 'string' ? t.terminal : fb
    if (h) {
      noteExplicitTerminalOpen(scope, h, { intent: 'user' })
    }
  }, [])
  const nativeChatScopeKey = mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
  const nativeChatSendError = useMobileNativeChatSendError({
    scopeKey: nativeChatScopeKey,
    showToast
  })
  const nativeChatTranscriptIsLocalReadable = useMobileNativeChatReadability(client, worktreeId)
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
  const botHost = scope.isFolderWorkspaceRoute ? hostBotsKey(hostId, executionHost) : null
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
    botItemsPageKey(hostId, worktreeId, executionHost, scope.botItemsPageSlot)
  )
  const sessionDictation = useMobileScreenDictation(
    scope,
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
  return {
    nativeChatScopeKey,
    nativeChatSendError,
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
    terminalAgentWatched,
    ...sessionDictation
  }
}

export type MobileSessionNativeChatDictationModel = MobileSessionFeedbackCapabilitiesModel &
  ReturnType<typeof useMobileSessionNativeChatDictation>
