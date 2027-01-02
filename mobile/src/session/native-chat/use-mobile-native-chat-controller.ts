import { asyncQuestionSourceScope } from '#shared/native-chat/input/native-chat-ask'
import { useCallback, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { StructuredAgentSessionHostSupport } from './agent-session/mobile-structured-agent-session-host-support'
import { useMobileNativeChatDrafts } from './composer/drafts/use-mobile-native-chat-drafts'
import { useMobileNativeChatWorkspaceCatalog } from './composer/attachments/use-mobile-native-chat-workspace-catalog'
import { useMobileNativeChatMessageSend } from './transcript/sending/use-mobile-native-chat-message-send'
import { useMobileNativeChatSessionOptionController } from './input/session-options/use-mobile-native-chat-session-option-controller'
import { useMobileNativeChatSessionLane } from './conversation/use-mobile-native-chat-session-lane'
import { useMobileStructuredNativeChatSendBridge } from './composer/delivery/use-mobile-structured-native-chat-send-bridge'
import { useMobileNativeChatPendingHistory } from './transcript/ingestion/use-mobile-native-chat-pending-history'
import { useMobileNativeChatTerminalTurn } from './transcript/ingestion/use-mobile-native-chat-terminal-turn'
import type { MobileNativeChatController } from './mobile-native-chat-controller-contract'
import { useMobileBridgeChatPromptWrites } from './input/prompts/use-mobile-bridge-chat-prompt-writes'
import { useMobileNativeChatActiveResolution } from './conversation/use-mobile-native-chat-active-resolution'
import { useClaimTerminalAskDraft } from './input/prompts/mobile-native-chat-prompt-drafts'
import { useMobileNativeChatPromptController } from './input/prompts/use-mobile-native-chat-prompt-controller'
import { nativeChatPendingSendPlacement } from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import { TERMINAL_SEND_PRECEDING_WRITES_RUNTIME_CAPABILITY } from '#shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { agentStatusAuthorityObservedAt } from '#shared/agent-status/contracts/agent-status-freshness'
import { mobileNativeChatScopeKey } from './conversation/mobile-native-chat-scope-key'
import {
  BARE_GITHUB_REFERENCES_SWITCH,
  TURN_DIFFS_SWITCH,
  useMobileNativeChatDisplaySwitch
} from './preferences/use-mobile-native-chat-display-switch'
import { useMobileNativeChatCiResultLines } from './preferences/use-mobile-native-chat-ci-result-lines'
import { useReopenDoneWorkspaceOnChatSend } from './composer/delivery/mobile-native-chat-send-reopens-done-workspace'

type ControllerArgs = Parameters<typeof useMobileNativeChatActiveResolution>[0] & {
  botChat?: boolean
  itemLink?: Parameters<typeof useMobileNativeChatSessionLane>[0]['itemLink']
  client: RpcClient | null
  /** The route's paired host; differs from `client` only when a server executes the workspace. */
  pairedHostClient: RpcClient | null
  deviceTokenRef: MutableRefObject<string | null>
  nativeChatInputLeaseReady: boolean
  /** Live socket state; the lease collapses on disconnect but one render later. */
  connState: ConnectionState
  agentSessionHostSupport?: StructuredAgentSessionHostSupport | null
  hostCapabilities?: readonly string[] | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
  onSendError: Parameters<typeof useMobileNativeChatSessionLane>[0]['onSendError']
  // Any accepted chat write clears the held failure banner, including answers and permission replies.
  onQueuedEditNotice?: (message: string) => void
  onSendResolved: () => void
}

/** How far a computer's clock may run behind the phone's when it has told no time of its own. */
const CLOCK_DRIFT_MS = 60_000

export function useMobileNativeChatController(args: ControllerArgs): MobileNativeChatController {
  const { client, hostId, worktreeId, activeSessionTab, activeSessionTabId } = args
  const { activeHandleRef, deviceTokenRef, nativeChatInputLeaseReady, connState } = args
  const { agentSessionHostSupport = null, onSendError, onSendResolved } = args
  const {
    activeChatAgent,
    activeChatAgentConfirmed,
    activeChatAgentRef,
    activeChatResolution,
    activeChatSessionId,
    activeChatStructured,
    isTabChatView,
    sessionViewReady,
    setTabView,
    nativeChatStatus,
    showNativeChat,
    showNativeChatRef,
    sourceIdentity,
    streamIdentity,
    toggleTabChatView
  } = useMobileNativeChatActiveResolution(args)

  const scopeKey = mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
  useClaimTerminalAskDraft(
    showNativeChat ? null : scopeKey,
    !showNativeChat && connState === 'connected' && activeSessionTab?.type === 'terminal'
      ? activeSessionTab.agentStatus
      : null
  )

  // Fixed hook order mounts the lane before drafts; defer Edit’s append through a ref and delete nothing until copying succeeds.
  const appendComposerTextRef = useRef<(text: string) => boolean>(() => false)
  const nativeChatLane = useMobileNativeChatSessionLane({
    ...args,
    composerScopeKey: scopeKey,
    structured: activeChatStructured,
    resolution: activeChatResolution,
    sourceIdentity,
    enabled: showNativeChat,
    hostSupport: agentSessionHostSupport,
    appendComposerTextRef,
    onActionResolved: onSendResolved
  })
  const { structuredSession: structuredNativeChat, session: nativeChatSession } = nativeChatLane
  // CI result lines come only from structured sessions' journals, so a terminal chat reads nothing.
  const readsCiLines = showNativeChat && activeChatStructured
  const showsCiResultLines = useMobileNativeChatCiResultLines(args.pairedHostClient, readsCiLines)
  const {
    draftKey: chatDraftKey,
    setComposerText: setChatComposerText,
    getComposerEditGeneration: getChatComposerEditGeneration,
    appendComposerText,
    pending: chatPending,
    imagePreviewsByMessageId: chatImagePreviewsByMessageId,
    captureSendOrigin,
    readSeededLaunchDraft,
    readSeededLaunchDraftSeed,
    clearDraftForSend,
    restoreRejectedDraft,
    showSend,
    refuseSend,
    withdrawSend,
    holdUnconfirmedSend
  } = useMobileNativeChatDrafts({
    hostId,
    worktreeId,
    tabId: activeSessionTabId,
    sessionId: activeChatSessionId,
    messages: nativeChatSession.messages,
    launchDraft: activeSessionTab?.launchDraft ?? null,
    launchDraftCreatedAt: activeSessionTab?.launchDraftCreatedAt ?? null,
    // Off-chat null would look like host retraction and permanently decline launch prefill; preserve the draft plus visibility.
    chatActive: showNativeChat,
    transcriptLoading: nativeChatSession.transcriptLoading,
    transcriptSettled: nativeChatSession.status === 'ready',
    connected: connState === 'connected',
    onSendError
  })

  // Require both input lease and live connection; remembered-only agents may now be shells and must never receive chat writes.
  const inputSendable = activeChatStructured
    ? client != null && activeChatSessionId != null && connState === 'connected'
    : nativeChatInputLeaseReady && connState === 'connected' && activeChatAgentConfirmed

  const sendsWhole =
    args.hostCapabilities?.includes(TERMINAL_SEND_PRECEDING_WRITES_RUNTIME_CAPABILITY) === true

  const { stop: handleNativeChatStop, ...bridgePromptWrites } = useMobileBridgeChatPromptWrites({
    client,
    enabled: inputSendable && !activeChatStructured,
    sendsWhole,
    handleRef: activeHandleRef,
    deviceTokenRef,
    agentRef: activeChatAgentRef,
    sessionId: activeChatSessionId,
    streamIdentity,
    onSendError
  })

  const { hasPromptCard, ...prompts } = useMobileNativeChatPromptController({
    enabled: activeChatStructured || activeChatResolution != null,
    structured: activeChatStructured ? structuredNativeChat : null,
    status: nativeChatStatus,
    session: nativeChatSession,
    scopeKey,
    sessionId: activeChatSessionId,
    streamIdentity,
    asyncSourceScope: activeChatStructured
      ? structuredNativeChat.asyncQuestionSourceScope
      : asyncQuestionSourceScope({
          kind: 'transcript',
          agent: activeChatAgent,
          sessionId: activeChatSessionId,
          transcriptPath: activeChatResolution?.transcriptPath ?? null
        }),
    visible: showNativeChat,
    terminal: bridgePromptWrites,
    onSendResolved
  })

  useMobileNativeChatPendingHistory(
    showNativeChat && !activeChatStructured ? nativeChatSession : null,
    chatPending
  )
  const terminalTurn = useMobileNativeChatTerminalTurn({
    status: nativeChatStatus,
    resolution: activeChatResolution,
    session: activeChatStructured ? null : nativeChatSession,
    latestPendingId: chatPending.at(-1)?.id ?? null,
    pending: chatPending,
    hasPromptCard,
    scopeKey: streamIdentity,
    stop: handleNativeChatStop
  })
  const activeTurn = activeChatStructured ? structuredNativeChat : terminalTurn
  const workingEpoch = terminalTurn.workingEpoch
  const placedChatPending = useMemo(
    () =>
      chatPending.map((entry) => ({
        ...entry,
        pendingSend:
          entry.delivery === 'rejected'
            ? ('queued' as const)
            : nativeChatPendingSendPlacement(entry, workingEpoch)
      })),
    [chatPending, workingEpoch]
  )
  const statusObservedAt = nativeChatStatus
    ? agentStatusAuthorityObservedAt(nativeChatStatus)
    : null
  const captureTerminalSendOrigin = useCallback(
    (text: string, sentAt?: number) => {
      const origin = captureSendOrigin(text, sentAt)
      if (!origin) {
        return null
      }
      // No session to name a row yet: only the computer's own clock tells its history from the sent row.
      const boundary = origin.pendingKey
        ? origin.boundary
        : {
            ...origin.boundary,
            afterMessageTimestamp: statusObservedAt ?? origin.sentAt - CLOCK_DRIFT_MS
          }
      return { ...origin, boundary, queuedDuringWorkingEpoch: workingEpoch }
    },
    [captureSendOrigin, statusObservedAt, workingEpoch]
  )

  const workspaceCatalog = useMobileNativeChatWorkspaceCatalog(args, activeChatAgent)

  const recordSessionOptionCommandRef = useRef<(command: string) => void>(() => {})

  const reopenOnSend = useReopenDoneWorkspaceOnChatSend(client, worktreeId, {
    continuation: structuredNativeChat.interruptedContinue
  })
  const terminalSend = useMobileNativeChatMessageSend({
    client,
    enabled: inputSendable && !activeChatStructured,
    sendsWhole,
    handleRef: activeHandleRef,
    deviceTokenRef,
    agentRef: activeChatAgentRef,
    commandSendRef: recordSessionOptionCommandRef,
    captureSendOrigin: captureTerminalSendOrigin,
    readSeededLaunchDraftSeed,
    clearDraftForSend,
    restoreRejectedDraft,
    showSend,
    refuseSend,
    withdrawSend,
    holdUnconfirmedSend,
    onSendError,
    onMessageAccepted: reopenOnSend.reopenAfterMessage
  })

  const structuredSend = useMobileStructuredNativeChatSendBridge({
    agent: activeChatResolution?.agent,
    sessionCommands: nativeChatLane.sessionCommands.commands,
    sendStructured: structuredNativeChat.sendWithOutcome,
    captureSendOrigin,
    clearDraftForSend,
    restoreRejectedDraft,
    holdUnconfirmed: structuredNativeChat.holdUnconfirmed,
    onSendError,
    onMessageAccepted: reopenOnSend.reopenAfterMessage
  })

  const { nativeChatSessionOptions, recordCommand: recordNativeChatSessionOptionCommand } =
    useMobileNativeChatSessionOptionController({
      client,
      activeChatStructured,
      activeSessionTabId,
      agent: activeChatResolution?.agent ?? null,
      appliedSessionOptions:
        activeSessionTab?.launchAgent === activeChatResolution?.agent
          ? activeSessionTab?.appliedSessionOptions
          : undefined,
      dispatchCommand: terminalSend.dispatchCommand,
      hostId,
      connected: connState === 'connected',
      hostCapabilities: args.hostCapabilities,
      isTabChatView,
      isWorking: activeTurn.isWorking,
      reportedStatus: activeSessionTab?.agentStatus,
      structured: {
        optionPickerRequest: structuredNativeChat.optionPickerRequest,
        optionSurface: structuredNativeChat.optionSurface,
        conversationCommands: structuredNativeChat.conversationCommands,
        compactInstructions: structuredNativeChat.compactInstructions,
        snapshot: structuredNativeChat.optionSnapshot,
        pendingId: structuredNativeChat.pendingOptionId,
        appliesOnAttach: structuredNativeChat.appliesOnAttach,
        heldPick: structuredNativeChat.heldPick,
        harnessSwitch: structuredNativeChat.harnessSwitch,
        setOption: structuredNativeChat.setStructuredOption,
        invokeAction: structuredNativeChat.invokeStructuredOption
      },
      toggleTabChatView,
      worktreeId
    })
  useLayoutEffect(() => {
    recordSessionOptionCommandRef.current = recordNativeChatSessionOptionCommand
    appendComposerTextRef.current = appendComposerText
  }, [appendComposerText, recordNativeChatSessionOptionCommand])

  return {
    reportQueuedEditError: onSendError,
    chatComposerScopeKey: scopeKey,
    sessionViewReady,
    isTabChatView,
    setTabView,
    toggleTabChatView,
    showNativeChat,
    showNativeChatRef,
    nativeChatAgent: activeChatResolution?.agent ?? null,
    nativeChatPreWorkAgent:
      activeChatStructured && inputSendable && !args.botChat && placedChatPending.length === 0
        ? structuredNativeChat.preWorkAgent
        : null,
    nativeChatSessionLive: activeChatResolution?.sessionLive === true,
    chatDraftKey,
    setChatComposerText,
    getChatComposerEditGeneration,
    chatPending: placedChatPending,
    withdrawChatSend: withdrawSend,
    chatImagePreviewsByMessageId: activeChatStructured
      ? structuredNativeChat.imagePreviewsByMessageId
      : chatImagePreviewsByMessageId,
    nativeChatSession,
    nativeChatStructured: activeChatStructured,
    nativeChatAttentionRead: activeChatStructured ? structuredNativeChat.attentionRead : null,
    nativeChatVisualSource: activeChatStructured ? structuredNativeChat.visualSource : null,
    nativeChatItemSource:
      activeChatStructured && agentSessionHostSupport?.itemDetail === true
        ? structuredNativeChat.visualSource
        : null,
    nativeChatShowsCiResultLines: showsCiResultLines,
    nativeChatShowsTurnDiffs: useMobileNativeChatDisplaySwitch(
      TURN_DIFFS_SWITCH,
      args,
      showNativeChat
    ),
    nativeChatLinksBareGitHubReferences: useMobileNativeChatDisplaySwitch(
      BARE_GITHUB_REFERENCES_SWITCH,
      args,
      showNativeChat
    ),
    nativeChatTurnActive: activeChatStructured
      ? structuredNativeChat.isWorking
      : terminalTurn.turnActive,
    nativeChatAwaitingInput: activeChatStructured ? null : terminalTurn.awaitingInput,
    nativeChatTurnIndicator: activeChatStructured ? structuredNativeChat.turnIndicator : null,
    nativeChatWorkingStartedAt: activeTurn.workingStartedAt,
    nativeChatSettledTurns: activeTurn.settledTurns,
    nativeChatTurnJournal: activeChatStructured ? structuredNativeChat.turnJournal : null,
    nativeChatStreamedReply: activeChatStructured ? structuredNativeChat.streamedReply : null,
    nativeChatReceipts: activeChatStructured ? structuredNativeChat.receipts : null,
    nativeChatActionablePromptIds: structuredNativeChat.actionablePromptIds,
    nativeChatCommandRefusalCauses: structuredNativeChat.commandRefusalCauses,
    nativeChatCanStop: activeChatStructured ? structuredNativeChat.canStop : terminalTurn.isWorking,
    nativeChatSendFollowUp: activeChatStructured ? structuredNativeChat.sendFollowUp : null,
    nativeChatStreamingText: terminalTurn.streamingText,
    ...prompts,
    handleNativeChatStop: activeChatStructured ? structuredNativeChat.cancel : terminalTurn.stop,
    nativeChatQueued: structuredNativeChat.queued,
    nativeChatBackgroundTasks: activeChatStructured ? structuredNativeChat.backgroundTasks : null,
    nativeChatContextUsage: activeChatStructured ? structuredNativeChat.contextUsage : null,
    nativeChatInterruptedContinue: activeChatStructured ? reopenOnSend.interruptedContinue : null,
    nativeChatThreadGoal: activeChatStructured ? structuredNativeChat.threadGoal : null,
    nativeChatMcpPanel: activeChatStructured ? structuredNativeChat.mcpPanel : null,
    nativeChatAccountUsage: activeChatStructured ? structuredNativeChat.accountUsage : null,
    nativeChatRewind: activeChatStructured ? structuredNativeChat.rewind : undefined,
    ...workspaceCatalog,
    handleNativeChatSend: activeChatStructured ? structuredSend.send : terminalSend.send,
    handleNativeChatSendWithOutcome: activeChatStructured
      ? structuredSend.sendWithOutcome
      : terminalSend.sendWithOutcome,
    readSeededLaunchDraft,
    nativeChatSessionOptions,
    ...nativeChatLane.controllerFields,
    nativeChatAcceptsImages: !activeChatStructured || structuredNativeChat.acceptsImages,
    // Unknown (an older host, or not yet read) keeps Steer.
    nativeChatSteerInterrupts: activeChatStructured && structuredNativeChat.steering === 'queue',
    nativeChatForkSupport: activeChatStructured ? structuredNativeChat.forkSupport : undefined,
    nativeChatUsageLimit: activeChatStructured ? structuredNativeChat.usageLimit : null,
    nativeChatUnresolvedFailureRows: structuredNativeChat.unresolvedFailureRows,
    nativeChatStartFailureId: activeChatStructured ? structuredNativeChat.startFailureId : null
  }
}
