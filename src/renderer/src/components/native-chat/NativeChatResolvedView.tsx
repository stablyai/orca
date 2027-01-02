import { backendChatDelivery } from './session/terminal/send/native-chat-runtime-send'
import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { useShallow } from '@/store/shallow'
import { useNativeChatDeliveryProjection } from './session/terminal/delivery/use-native-chat-delivery-projection'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { useNativeChatLaunchDraftSignal } from './drafts/use-native-chat-launch-draft-adoption'
import { useNativeChatRetainedSession } from './session/terminal/read/use-native-chat-retained-session'
import { selectNativeChatViewState } from './session/status/native-chat-view-state'
import { NativeChatSubagentTranscripts } from './subagents/NativeChatSubagentTranscripts'
import { NativeChatSubagentSheetLayer } from './subagents/NativeChatSubagentSheetLayer'
import { NativeChatDock, NativeChatDockTranscript } from './pane/dock/NativeChatDock'
import {
  useNativeChatInteractiveSendReveal,
  useNativeChatRevealLatest
} from './messages/actions/use-native-chat-reveal-latest'
import { useNativeChatLaunchPromptDeliveryNotice } from './session/terminal/delivery/use-native-chat-launch-prompt-delivery-notice'
import { NativeChatComposer } from './composer/NativeChatComposer'
import { NativeChatComposerTrayStack } from './composer/tray/NativeChatComposerTrayStack'
import { useNativeChatCanSend } from './host-access/use-native-chat-can-send'
import { NativeChatInteractiveCard } from './prompts/NativeChatInteractiveCard'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import { approvalHoldsComposer } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { nativeChatAskRequiresTerminal } from '../../../../shared/native-chat/native-chat-agent-support'
import { useNativeChatTerminalPromptCard } from './prompts/use-native-chat-interactive-prompt-card'
import { NativeChatPromptStrip } from './prompts/NativeChatPromptCollapse'
import { NativeChatEmptyState } from './host-access/NativeChatEmptyState'
import { useNativeChatInteractiveSend } from './session/terminal/send/use-native-chat-interactive-send'
import { shouldClearNativeChatWorkingSuppression } from '../../../../shared/native-chat/transcript/streaming/native-chat-working-suppression'
import { resolveNativeChatTerminalTurn } from '../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import { useNativeChatTerminalTurnTiming } from './conversation/turns/use-native-chat-terminal-turn-timing'
import { shouldPruneLaunchPrompt } from './session/terminal/delivery/native-chat-pending'
import { pendingSendsAsMessages } from '../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import {
  useNativeChatPendingDelivery,
  useNativeChatOptimisticSend
} from './session/terminal/delivery/use-native-chat-pending-delivery'
import {
  appendCommandMarkerCache,
  commandMarkersAsMessages,
  readCommandMarkerCache,
  type NativeChatCommandMarker
} from './session/terminal/delivery/native-chat-command-marker'
import {
  deriveNativeChatStreamingText,
  nativeChatStreamingMessage
} from '../../../../shared/native-chat/transcript/streaming/native-chat-streaming'
import { createNativeChatRuntimeSelector } from './pane/ownership/native-chat-runtime-owner'
import type { NativeChatResolvedViewProps } from './native-chat-view-types'
import { useNativeChatSurface, type NativeChatSurfaceArgs } from './use-native-chat-surface'
import { NativeChatSurface, NativeChatSurfaceFindBar } from './NativeChatSurface'
import { runNativeChatTerminalPaneShortcut } from './pane/routing/native-chat-pane-shortcut'
import { NativeChatMarkdownImageOwnerContext } from './media/images/native-chat-markdown-image-owner'
import { useRecheckNativeChatFileLinksWhenTurnEnds } from './links/actions/use-native-chat-file-link-existence'
import { useNativeChatLocalCommandAnswer } from './session/options/terminal/use-native-chat-local-command-answer'
import { useNativeChatAgentPresenceStatus } from './session/status/use-native-chat-agent-presence'
import { NativeChatPaneViewMemoryContext } from './pane/ownership/native-chat-pane-view-memory'
import { useNativeChatPromptCardMemory } from './pane/ownership/use-native-chat-prompt-card-memory'
import { nativeChatCardDismissKey } from '#shared/native-chat/input/approvals/native-chat-prompt-dismiss-key'
import type { InteractivePromptCard } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { appStoreActions } from '@/store/actions'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

export function NativeChatResolvedView({
  paneKey,
  agent,
  sessionId,
  transcriptPath,
  isVisible,
  isFocusedGroup,
  targetPtyId,
  terminalTabId,
  ownsTabWideLaunchDraft,
  onSwitchToTerminal,
  readTerminalDraft,
  contextMenuActions
}: NativeChatResolvedViewProps): React.JSX.Element {
  // Route reads/subscriptions through the pane’s runtime owner; null retains local routing.
  const selectOwner = useMemo(() => createNativeChatRuntimeSelector(terminalTabId), [terminalTabId])
  const runtimeEnvironmentId = useAppStoreFields(
    ['tabsByWorktree', ...workspaceOwnerKeys],
    selectOwner
  )
  const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
  const fileLinkContext = imageOwner?.fileLinkContext ?? null
  const imageRuntimeContext = imageOwner?.runtimeContext ?? null
  const session = useNativeChatRetainedSession({
    paneKey,
    agent,
    sessionId,
    transcriptPath,
    runtimeEnvironmentId,
    enabled: isVisible
  })
  const launchPrompt = useAppStoreEntry(
    'nativeChatLaunchPromptByTabId',
    terminalTabId,
    (entry) => entry ?? null
  )
  const clearNativeChatLaunchPrompt = appStoreActions.clearNativeChatLaunchPrompt
  const paneLaunchPrompt = launchPrompt?.agent === agent ? launchPrompt : null
  // Adopt the TUI’s unsent launch context into the GUI composer.
  const launchDraftSignal = useNativeChatLaunchDraftSignal({ terminalTabId, agent, session })
  const agentPresence = useNativeChatAgentPresenceStatus({
    paneKey,
    agent,
    sessionId,
    transcriptPath: transcriptPath ?? null,
    onShowTerminal: onSwitchToTerminal
  })
  // Use the live session’s reconciled lifecycle for every working-state consumer; an exited agent works on nothing.
  const liveWorking = session.status === 'working' && !agentPresence.exited
  const { hookPreview, workingEpoch, turnEpoch } = useAgentStatusSelector(
    paneKey,
    useShallow((entry) => ({
      // The same field carries tool output, which must never appear as an assistant reply.
      hookPreview:
        liveWorking && entry?.lastAssistantMessageIsToolOutput !== true
          ? entry?.lastAssistantMessage
          : undefined,
      // A coalesced interrupt and restart can stay working while its epoch changes.
      workingEpoch: entry?.stateStartedAt ?? null,
      turnEpoch: entry?.turnStartedAt ?? null
    }))
  )
  const sendWorkingEpoch =
    (session.hookWorking ?? liveWorking) || session.hookAwaitingInput ? turnEpoch : undefined
  const canSend = useNativeChatCanSend(targetPtyId)
  // Share verified composer delivery with prompt answers and ESC-based Stop.
  const send = useNativeChatInteractiveSend(paneKey, targetPtyId, agent)
  const { messageListRef, revealLatest } = useNativeChatRevealLatest()
  const interactiveSend = useNativeChatInteractiveSendReveal(send, targetPtyId, revealLatest)
  const [workingInterrupted, setWorkingInterrupted] = useState(false)
  const previousWorkingEpochRef = useRef<number | null>(null)
  const composerRef = useRef<NativeChatComposerHandle>(null)
  // Keep Paste targeted while the question card replaces the composer.
  const questionAnswerInputRef = useRef<HTMLTextAreaElement>(null)

  // Keep optimistic echoes until their transcript turns land so sent messages never disappear during catch-up.
  const commandMarkerScope = useMemo(
    () => ({ paneKey, agent, sessionId }),
    [paneKey, agent, sessionId]
  )
  const delivery = useNativeChatPendingDelivery({
    paneKey,
    terminalTabId,
    agent,
    session,
    composerRef,
    workingEpoch: sendWorkingEpoch,
    turnEpoch
  })
  const { pending, record, clear } = delivery
  // Slash commands are local session-scoped feedback, not user turns; cap and cache their markers.
  const [commandMarkers, setCommandMarkers] = useState<NativeChatCommandMarker[]>(() =>
    readCommandMarkerCache(commandMarkerScope)
  )
  const [prevCommandMarkerScope, setPrevCommandMarkerScope] = useState(commandMarkerScope)
  if (prevCommandMarkerScope !== commandMarkerScope) {
    setPrevCommandMarkerScope(commandMarkerScope)
    setCommandMarkers(readCommandMarkerCache(commandMarkerScope))
    setWorkingInterrupted(false)
  }
  useEffect(() => {
    if (!paneLaunchPrompt || !shouldPruneLaunchPrompt(paneLaunchPrompt, session.messages)) {
      return
    }
    clearNativeChatLaunchPrompt(terminalTabId)
  }, [clearNativeChatLaunchPrompt, paneLaunchPrompt, session.messages, terminalTabId])
  const onOptimisticSend = useNativeChatOptimisticSend(record, setWorkingInterrupted)
  // Why stable: a per-frame identity would rebuild the session-options surface on every transcript update.
  const onSlashCommand = useLatestHandler((command: string, output?: string) => {
    const { messages, readPhase } = session
    const remote = Boolean(runtimeEnvironmentId) || isWebClientLocation()
    const transcript = { messages, readPhase, remote }
    setCommandMarkers(appendCommandMarkerCache(commandMarkerScope, command, transcript, output))
  })

  const { launchPromptMessage, sessionAfterCommandBoundaries } = useNativeChatDeliveryProjection(
    paneLaunchPrompt,
    session,
    commandMarkers
  )
  // Why: answer from the conversation the pane shows, so a `/clear` sent here reads as reset.
  const answerLocally = useNativeChatLocalCommandAnswer(agent, sessionAfterCommandBoundaries)
  const launchPromptDeliveryNotices = useNativeChatLaunchPromptDeliveryNotice(
    paneLaunchPrompt?.failed ? launchPromptMessage?.id : null,
    sessionAfterCommandBoundaries.messages
  )
  // Why memoized: a fresh map each render would re-render every memoized transcript row.
  const deliveryNotices = useMemo(
    () =>
      delivery.notices.size === 0
        ? launchPromptDeliveryNotices
        : new Map([...(launchPromptDeliveryNotices ?? []), ...delivery.notices]),
    [launchPromptDeliveryNotices, delivery.notices]
  )
  const {
    promptCard,
    presentation: promptCardPresentation,
    actionKey
  } = useNativeChatTerminalPromptCard({
    paneKey,
    targetPtyId,
    runtimeEnvironmentId,
    agent,
    sessionId,
    transcriptPath: transcriptPath ?? null,
    messages: sessionAfterCommandBoundaries.messages,
    transcriptSettled: session.readPhase === 'ready',
    // An answer typed after the agent exited would run in the shell.
    canSend: canSend && !agentPresence.sendBlocked
  })
  const { card: shownPromptCard, collapsedCard } = promptCardPresentation
  const mountedPromptCard = shownPromptCard ?? collapsedCard
  // A transcript card only appears once its read settles, so an absent card is unknown until then.
  const promptCardMemory = useNativeChatPromptCardMemory(
    nativeChatPromptCardMemoryOwner(
      mountedPromptCard,
      promptCardPresentation.occurrenceKey,
      paneKey,
      sessionId
    ),
    canSend && !agentPresence.sendBlocked && session.readPhase === 'ready'
  )
  const composerReady = shownPromptCard === null && targetPtyId !== null && canSend
  const pendingMessages = useMemo(
    () => pendingSendsAsMessages(pending, sessionAfterCommandBoundaries.messages, sendWorkingEpoch),
    [pending, sessionAfterCommandBoundaries.messages, sendWorkingEpoch]
  )
  const messagesWithPending = useMemo(
    () =>
      pendingMessages.length === 0
        ? sessionAfterCommandBoundaries.messages
        : [...sessionAfterCommandBoundaries.messages, ...pendingMessages],
    [sessionAfterCommandBoundaries.messages, pendingMessages]
  )
  const streamingText = useMemo(() => {
    return deriveNativeChatStreamingText({
      messages: messagesWithPending,
      previewText: hookPreview,
      working: liveWorking
    })
  }, [messagesWithPending, hookPreview, liveWorking])
  const sessionWithPending = useMemo<typeof session>(() => {
    if (pending.length === 0 && commandMarkers.length === 0 && !streamingText) {
      return sessionAfterCommandBoundaries
    }
    return {
      ...sessionAfterCommandBoundaries,
      messages: [
        ...sessionAfterCommandBoundaries.messages,
        ...commandMarkersAsMessages(commandMarkers),
        ...(streamingText ? [nativeChatStreamingMessage(streamingText)] : []),
        ...pendingMessages
      ]
    }
  }, [sessionAfterCommandBoundaries, pending, pendingMessages, commandMarkers, streamingText])
  // Include pending sends when selecting view state so the first echo leaves the empty screen immediately.
  // An exited agent's stale working row must not hold an empty chat on its loading state.
  const viewState = selectNativeChatViewState(
    agentPresence.exited && sessionWithPending.status === 'working'
      ? { ...sessionWithPending, status: 'ready' }
      : sessionWithPending
  )

  const isConversation = viewState.kind === 'ready'
  useEffect(() => {
    if (
      shouldClearNativeChatWorkingSuppression({
        working: liveWorking,
        interrupted: workingInterrupted,
        workingEpoch,
        previousWorkingEpoch: previousWorkingEpochRef.current
      })
    ) {
      setWorkingInterrupted(false)
    }
    if (liveWorking && workingEpoch != null) {
      previousWorkingEpochRef.current = workingEpoch
    }
    if (!liveWorking) {
      previousWorkingEpochRef.current = null
    }
  }, [liveWorking, workingInterrupted, workingEpoch])
  const { isWorking, turnActive, awaitingInput } = resolveNativeChatTerminalTurn({
    isConversation,
    working: liveWorking,
    hookAwaitingInput: session.hookAwaitingInput === true && !agentPresence.exited,
    interrupted: workingInterrupted,
    hasPromptCard: promptCard !== null
  })
  const turnTiming = useNativeChatTerminalTurnTiming(paneKey, session.messages, turnActive)
  useRecheckNativeChatFileLinksWhenTurnEnds(turnActive)

  const stopRequest = useRef(0)
  useLayoutEffect(
    () => () => {
      stopRequest.current++
    },
    [paneKey, targetPtyId, sessionId, turnEpoch]
  )
  const stopAgent = useCallback(() => {
    setWorkingInterrupted(true)
    clear()
    const delivery = targetPtyId && backendChatDelivery(targetPtyId)
    if (!delivery) {
      interactiveSend.cancel()
      return
    }
    const request = ++stopRequest.current
    interactiveSend.cancel((ok) => {
      if (!ok && request === stopRequest.current) {
        setWorkingInterrupted(false)
        delivery.onDeliverySettled(false)
      }
    })
  }, [interactiveSend, clear, targetPtyId])
  const onSplit = useMemo<NativeChatSurfaceArgs['onSplit']>(
    () =>
      contextMenuActions
        ? (shortcut) => runNativeChatTerminalPaneShortcut(shortcut, contextMenuActions)
        : undefined,
    [contextMenuActions]
  )
  const surface = useNativeChatSurface({
    tabId: terminalTabId,
    sessionId,
    isVisible,
    isFocusedGroup,
    composerRef,
    questionAnswerInputRef,
    transcriptRef: messageListRef,
    fileLinkContext,
    composerReady,
    surfaceReady: shownPromptCard !== null,
    conversationShown: isConversation,
    menu: { onSwitchToTerminal, actions: contextMenuActions },
    onSplit,
    // The terminal under this chat must not take a right-click meant for the chat's menu.
    onPointerDownCapture: (event) => {
      if (event.button === 2) {
        event.stopPropagation()
      }
    }
  })

  return (
    // Relative: a subagent sheet slides up over this pane.
    <NativeChatSurface surface={surface} working={isWorking} className="relative">
      <NativeChatSubagentSheetLayer paneKey={paneKey} sessionKey={`${agent}:${sessionId ?? ''}`}>
        <NativeChatDockTranscript>
          <NativeChatSurfaceFindBar surface={surface} isVisible={isVisible} />
          {viewState.kind === 'loading' ? (
            <NativeChatEmptyState kind="loading" />
          ) : viewState.kind === 'error' ? (
            <NativeChatEmptyState kind="error" message={viewState.message} />
          ) : viewState.kind === 'empty' ? (
            <NativeChatEmptyState kind="empty" agent={agent} />
          ) : (
            <NativeChatSubagentTranscripts
              find={surface.find}
              paneKey={paneKey}
              ref={messageListRef}
              session={sessionWithPending}
              isVisible={isVisible}
              isWorking={turnActive}
              expandSignal={false}
              {...turnTiming}
              awaitingInput={awaitingInput}
              deliveryNotices={deliveryNotices}
              runtimeContext={imageRuntimeContext}
            />
          )}
        </NativeChatDockTranscript>
        <NativeChatDock active={isVisible}>
          {/* A collapsed card stays mounted but hidden, so a partly answered question survives. */}
          {mountedPromptCard ? (
            <div
              data-native-chat-dock-contents
              hidden={collapsedCard !== null}
              inert={collapsedCard !== null}
              className="contents"
            >
              <NativeChatPaneViewMemoryContext value={promptCardMemory}>
                <NativeChatInteractiveCard
                  key={actionKey}
                  card={mountedPromptCard}
                  send={interactiveSend}
                  requiresTerminal={nativeChatAskRequiresTerminal(agent)}
                  onAnswerInTerminal={onSwitchToTerminal}
                  onDismiss={promptCardPresentation.dismiss}
                  onCollapse={
                    mountedPromptCard?.kind === 'approval' &&
                    approvalHoldsComposer(mountedPromptCard.approval)
                      ? undefined
                      : promptCardPresentation.collapse
                  }
                  shouldFocus={shownPromptCard !== null && isVisible && isFocusedGroup}
                  answerInputRef={questionAnswerInputRef}
                />
              </NativeChatPaneViewMemoryContext>
            </div>
          ) : null}
          {collapsedCard ? (
            <NativeChatPromptStrip card={collapsedCard} onExpand={promptCardPresentation.expand} />
          ) : null}
          <NativeChatComposerTrayStack />
          {/* Honor mobile PTY ownership; retain the hidden composer’s state but detach its ref from typing, paste and focus routes. */}
          <div
            data-native-chat-dock-contents
            data-native-chat-composer-dock-sibling=""
            hidden={shownPromptCard !== null}
            className="contents"
          >
            <NativeChatComposer
              ref={shownPromptCard ? undefined : composerRef}
              inputOwnedByCard={shownPromptCard !== null}
              terminalTabId={terminalTabId}
              paneKey={paneKey}
              targetPtyId={targetPtyId}
              agent={agent}
              canSend={canSend}
              isWorking={isWorking}
              onStop={stopAgent}
              turnId={`${turnEpoch}:${workingEpoch}`}
              onOptimisticSend={onOptimisticSend}
              onOptimisticSendCanceled={delivery.cancel}
              optimisticSendOutcome={{
                reject: delivery.reject,
                rejectUncertain: delivery.rejectUncertain,
                holdUnconfirmed: delivery.holdUnconfirmed,
                holdUnanswered: delivery.holdUnanswered,
                returnToComposer: delivery.returnToComposer
              }}
              onSlashCommand={onSlashCommand}
              onSubmitted={revealLatest}
              answerCommandLocally={answerLocally}
              onSwitchToTerminal={onSwitchToTerminal}
              notices={agentPresence.notices}
              sendBlocked={agentPresence.sendBlocked}
              launchSeed={{ ...launchDraftSignal, ownsTabWideLaunchDraft, readTerminalDraft }}
              // Recall uses sent prompts plus commands. Streaming assistant text changes on every update.
              recallSource={{ messages: messagesWithPending, commands: commandMarkers }}
            />
          </div>
        </NativeChatDock>
      </NativeChatSubagentSheetLayer>
    </NativeChatSurface>
  )
}

/** A question's unsent answer outlives a same-session restart's new PTY; the PTY-scoped key still guards submission. */
function nativeChatPromptCardMemoryOwner(
  card: InteractivePromptCard,
  occurrenceKey: string | null,
  paneKey: string,
  sessionId: string | null | undefined
): string | null {
  if (card === null || occurrenceKey === null) {
    return null
  }
  return card.kind === 'question'
    ? JSON.stringify([paneKey, sessionId ?? null, nativeChatCardDismissKey(card)])
    : occurrenceKey
}
