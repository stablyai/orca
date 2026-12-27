import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useCallback, useEffect } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import {
  AGENT_SESSION_PHONE_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_PHONE_IMAGE_RETRY_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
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
import { useMobileIncomingShareClaim } from '../../share/use-mobile-incoming-share-claim'
import { SHARED_DOCUMENTS_DIRECTORY } from '../../share/incoming-share'
import { mobileNativeChatDraftDestination } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { mobileNativeChatFileReference } from '../../session/native-chat/links/mobile-native-chat-file-reference'
import { saveMobileWorkspaceFile } from '../mobile-workspace-file-save'

export function useMobileSessionAttachments(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'workspace'
    | 'tabState'
    | 'terminalState'
    | 'diffNotes'
    | 'sheets'
    | 'connectionRefs'
    | 'streams'
    | 'selection'
    | 'liveInput'
    | 'hostFeatures'
    | 'feedback'
    | 'nativeChat'
    | 'terminalWebview'
    | 'accessorySelection'
  >
) {
  const { worktreeId, hostId, isFloatingWorkspaceRoute } = scope.route
  const { worktreePath } = scope.workspace
  const { client, connState, hostCapabilities } = scope.connection
  const { activeHandle, activeSessionTabIdRef } = scope.tabState
  const { pendingDiffNotesDelivery } = scope.diffNotes
  const { showCreateTabDrawer } = scope.sheets
  const { selectModeActive, setCanPaste, terminalsLoaded } = scope.terminalState
  const { ptyModesRef, terminalRefs } = scope.streams
  const { deviceTokenRef, clientRef, connStateRef } = scope.connectionRefs
  const { activeHandleRef, activeSessionTabTypeRef, activeSessionTab } = scope.selection
  const { flushPendingLiveInputBeforeExternalSend, canSend } = scope.liveInput
  const { showToast } = scope.feedback
  const {
    nativeChatScopeKey,
    nativeChatSendError,
    nativeChatInputLeaseReadyRef,
    nativeChatInputLeaseReady,
    nativeChatController
  } = scope.nativeChat
  const { getActiveWorktreeConnectionId, refreshCanPaste } = scope.accessorySelection
  const { agentSessionHostSupport } = scope.hostFeatures
  const executionHost = useWorkspaceExecutionHost()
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
    sendTerminalUserInput: scope.terminalWebview.sendTerminalUserInput,
    sendTerminalUserInputChunks: scope.terminalWebview.sendTerminalUserInputChunks,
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
  const { chatDraftKey, appendChatComposerText, nativeChatItemSource } = nativeChatController
  useMobileIncomingShareClaim({
    composerVisible: nativeChatController.showNativeChat && chatDraftKey !== null,
    // Structured image support is known only once the host's capabilities load, and a document's
    // mention needs the workspace path, which a floating workspace never has.
    canAttach:
      client !== null &&
      connState === 'connected' &&
      (worktreePath !== null || isFloatingWorkspaceRoute) &&
      (structuredNativeChat ? agentSessionHostSupport != null : activeHandle !== null),
    acceptsImages: nativeChatController.nativeChatAcceptsImages,
    openDraft: () => {
      const draft = chatDraftKey ? mobileNativeChatDraftDestination(chatDraftKey) : null
      return {
        isOpen: () => draft?.active === true,
        append: (text) => draft !== null && appendChatComposerText(text, draft)
      }
    },
    attachImages: (picked) => nativeChatImages.attachImage('files', picked),
    saveDocument: (file) => {
      if (!client) {
        return Promise.reject(new Error('disconnected'))
      }
      return saveMobileWorkspaceFile(
        client,
        { exec: executionHost ?? 'local', worktree: worktreeId },
        SHARED_DOCUMENTS_DIRECTORY,
        file
      )
    },
    fileReference: (path) =>
      mobileNativeChatFileReference(path, nativeChatItemSource, worktreePath),
    showToast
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
