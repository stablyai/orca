import { useCallback, useEffect } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import {
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useClipboardReader } from '../../platform/clipboard/clipboard'
import { triggerSelection, triggerError } from '../../platform/haptics/haptics'
import { resolveMobileImageAttachmentAgent } from './mobile-image-paste-agent'
import { useMobileNewTabAgentOptions } from '../../session/agent-launch/use-mobile-new-tab-agent-options'
import { useMobileSessionImageAttachments } from './use-mobile-session-image-attachments'
import { useMobileNativeChatStructuredComposer } from '../../session/native-chat/composer/commands/use-mobile-native-chat-structured-composer'
import {
  isMobileNativeChatAgentConfirmed,
  resolveMobileNativeChatSessionId
} from '../../session/native-chat/conversation/mobile-native-chat-eligibility'
import { useMobileAttachmentInputLeaseGate } from './use-mobile-attachment-input-lease-gate'
import { useMobileTerminalPaste } from '../../terminal/session/input-controls/use-mobile-terminal-paste'
import type { MobileSessionAccessorySelectionModel } from '../../terminal/session/accessory-keys/use-mobile-session-accessory-selection'

type MobileSessionAttachmentsScope = Pick<
  MobileSessionAccessorySelectionModel,
  | 'worktreeId'
  | 'client'
  | 'connState'
  | 'hostCapabilities'
  | 'activeHandle'
  | 'pendingDiffNotesDelivery'
  | 'showCreateTabDrawer'
  | 'selectModeActive'
  | 'setCanPaste'
  | 'ptyModesRef'
  | 'deviceTokenRef'
  | 'clientRef'
  | 'connStateRef'
  | 'terminalRefs'
  | 'activeHandleRef'
  | 'activeSessionTabTypeRef'
  | 'flushPendingLiveInputBeforeExternalSend'
  | 'canSend'
  | 'showToast'
  | 'nativeChatScopeKey'
  | 'nativeChatSendError'
  | 'nativeChatInputLeaseReadyRef'
  | 'nativeChatInputLeaseReady'
  | 'nativeChatController'
  | 'getActiveWorktreeConnectionId'
  | 'refreshCanPaste'
  | 'activeSessionTab'
  | 'activeSessionTabIdRef'
  | 'agentSessionHostSupport'
  | 'hostId'
  | 'terminalsLoaded'
  | 'sendTerminalUserInput'
  | 'sendTerminalUserInputChunks'
>

export function useMobileSessionAttachments(scope: MobileSessionAttachmentsScope) {
  const {
    worktreeId,
    client,
    connState,
    hostCapabilities,
    activeHandle,
    pendingDiffNotesDelivery,
    showCreateTabDrawer,
    selectModeActive,
    setCanPaste,
    ptyModesRef,
    deviceTokenRef,
    clientRef,
    connStateRef,
    terminalRefs,
    activeHandleRef,
    activeSessionTabTypeRef,
    flushPendingLiveInputBeforeExternalSend,
    canSend,
    showToast,
    nativeChatScopeKey,
    nativeChatSendError,
    nativeChatInputLeaseReadyRef,
    nativeChatInputLeaseReady,
    nativeChatController,
    getActiveWorktreeConnectionId,
    refreshCanPaste,
    activeSessionTab,
    activeSessionTabIdRef,
    agentSessionHostSupport,
    hostId,
    terminalsLoaded
  } = scope
  const clipboardContents = useClipboardReader().contents
  const agent = resolveMobileImageAttachmentAgent(
    activeSessionTab,
    nativeChatController.nativeChatAgent
  )
  const resetPredictiveEchoForHandle = useCallback(
    (handle: string) => {
      terminalRefs.current.get(handle)?.resetPredictiveEcho?.()
    },
    [terminalRefs]
  )
  const handlePaste = useMobileTerminalPaste({
    sendTerminalUserInput: scope.sendTerminalUserInput,
    sendTerminalUserInputChunks: scope.sendTerminalUserInputChunks,
    client,
    agent,
    activeHandle,
    activeHandleRef,
    activeSessionTabTypeRef,
    canSend,
    connStateRef,
    clientRef,
    deviceTokenRef,
    flushPendingLiveInputBeforeExternalSend,
    getActiveWorktreeConnectionId,
    onError: triggerError,
    onStart: triggerSelection,
    onBeforeSend: resetPredictiveEchoForHandle,
    ptyModesRef,
    refreshCanPaste,
    showToast
  })

  const flushPendingLiveInputBeforeAttachmentSend = useMobileAttachmentInputLeaseGate({
    flushPendingLiveInputBeforeExternalSend,
    connStateRef,
    activeHandleRef,
    activeSessionTabTypeRef,
    nativeChatInputLeaseReadyRef,
    showToast
  })

  const beforeTerminalAttachmentSend = useCallback(
    async (terminal: string) => {
      const ok = await flushPendingLiveInputBeforeAttachmentSend(terminal)
      if (ok) {
        terminalRefs.current.get(terminal)?.resetPredictiveEcho?.()
      }
      return ok
    },
    [flushPendingLiveInputBeforeAttachmentSend, terminalRefs]
  )

  const supportsPasteId = useOptionalRouteCapability(AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY)
  const phoneAttachments = useOptionalRouteCapability(
    AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  const structuredNativeChat = activeSessionTab?.type === 'agent-session'
  const nativeChatSessionId = resolveMobileNativeChatSessionId(activeSessionTab)
  // Terminal attachments paste immediately; native chat defers composer chips until submit.
  const {
    attachImage,
    cancelPendingInlineAttachment,
    isAttaching,
    isAttachmentBusy,
    nativeChatImages,
    nativeChatFiles
  } = useMobileSessionImageAttachments({
    client,
    agent,
    activeHandle,
    activeHandleRef,
    activeTabId: activeSessionTab?.id ?? null,
    activeTabIdRef: activeSessionTabIdRef,
    canSend,
    connState,
    deviceTokenRef,
    nativeChatScopeKey,
    nativeChatInputLeaseReady,
    nativeChatAgentConfirmed: isMobileNativeChatAgentConfirmed(activeSessionTab),
    getActiveWorktreeConnectionId,
    beforeTerminalSend: beforeTerminalAttachmentSend,
    nativeChatBaseSend: nativeChatController.handleNativeChatSendWithOutcome,
    structuredNativeChat,
    phoneAttachments: phoneAttachments && supportsPasteId,
    nativeChatSessionId,
    readSeededLaunchDraft: nativeChatController.readSeededLaunchDraft,
    showToast,
    onNativeChatSendError: nativeChatSendError.show,
    onUploadStart: triggerSelection,
    onError: triggerError
  })
  const nativeChatStructuredComposer = useMobileNativeChatStructuredComposer({
    structured: structuredNativeChat,
    sessionCommands: nativeChatController.nativeChatSessionCommands,
    acceptsFiles: agentSessionHostSupport?.phoneAttachments === true,
    conversationCommands:
      nativeChatController.nativeChatSessionOptions?.controller.conversationCommands,
    compactInstructions:
      nativeChatController.nativeChatSessionOptions?.controller.compactInstructions,
    files: nativeChatFiles,
    attachImage: nativeChatController.nativeChatAcceptsImages
      ? nativeChatImages.attachImage
      : undefined,
    threadGoal: nativeChatController.nativeChatThreadGoal,
    mcpPanel: nativeChatController.nativeChatMcpPanel,
    accountUsage: nativeChatController.nativeChatAccountUsage,
    onCommandNotice: nativeChatSendError.show
  })

  useEffect(() => {
    let mounted = true
    const refresh = () => {
      void clipboardContents().then(({ text, image }) => {
        if (mounted) {
          setCanPaste(text || image)
        }
      })
    }
    refresh()
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
      if (s === 'active') {
        refresh()
      } else if (selectModeActive && activeHandleRef.current) {
        terminalRefs.current.get(activeHandleRef.current)?.cancelSelect()
      }
    })
    return () => {
      mounted = false
      sub.remove()
    }
  }, [clipboardContents, selectModeActive, setCanPaste])

  const createTabAgents = useMobileNewTabAgentOptions({
    client,
    connState,
    hostId,
    hostCapabilities,
    worktreeId,
    open: showCreateTabDrawer || pendingDiffNotesDelivery !== null,
    // After the session's own first reads, so the list is ready by the first "+" tap.
    prefetch: terminalsLoaded
  })
  return {
    createTabAgentLoadState: createTabAgents.loadState,
    createTabAgentOptions: createTabAgents.options,
    createTabAgentSurfaceChoice: createTabAgents.surfaceChoice,
    handlePaste,
    flushPendingLiveInputBeforeAttachmentSend,
    attachImage,
    cancelPendingInlineAttachment,
    isAttaching,
    isAttachmentBusy,
    nativeChatImages,
    nativeChatStructuredComposer
  }
}

export type MobileSessionAttachmentsModel = MobileSessionAccessorySelectionModel &
  ReturnType<typeof useMobileSessionAttachments>
