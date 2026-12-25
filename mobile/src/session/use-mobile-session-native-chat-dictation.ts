import { readListedHostBots, subscribeHostBots } from '../bots/core/host-bot-store'
import { botHomeWorktreeId, hostBotsKey } from '../bots/core/host-bots-read'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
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
import type { MobileSessionFeedbackCapabilitiesModel } from './use-mobile-session-feedback-capabilities'
import type { useMobileSessionSubagentLink } from './use-mobile-session-subagent-link'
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
  itemLink?: MobileSessionItemLink,
  subagentLink?: ReturnType<typeof useMobileSessionSubagentLink>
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
  const nativeChatController = useMobileNativeChatController({
    botChat,
    itemLink: itemLink && subagentLink ? { ...itemLink, subagent: subagentLink } : itemLink,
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
  const { toggleTabChatView, showNativeChat, showNativeChatRef } = nativeChatController
  nativeChatSendError.bannerMountedRef.current = showNativeChat
  nativeChatSendError.keepWhile(nativeChatController.nativeChatCommandRefusalCauses)
  const nativeChatOverlayInputLockReason = mobileNativeChatOverlayInputLockReason(
    activeSessionTab,
    connState,
    nativeChatInputLockReason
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
    ...sessionDictation
  }
}

export type MobileSessionNativeChatDictationModel = MobileSessionFeedbackCapabilitiesModel &
  ReturnType<typeof useMobileSessionNativeChatDictation>
