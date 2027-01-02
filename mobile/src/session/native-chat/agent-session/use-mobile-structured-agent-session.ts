import { useMobileStructuredAsyncQuestions } from './use-mobile-structured-async-questions'
import { useMobileStructuredReadError } from './use-mobile-structured-read-error'
import { useMobileChatAttentionReadState } from '../status/use-mobile-chat-attention-read'
import { useMobileStartFailureId } from '../status/use-mobile-start-failure-id'
import { useMobileUnresolvedFailureRows } from '../status/use-mobile-unresolved-failure-rows'
import { structuredChatTranscriptIdentity } from '../transcript/persistence/mobile-native-chat-transcript-store'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useMobileTuiAgentLabel } from '../../../agents/use-mobile-tui-agent-label'
import {
  mobileStructuredAgentSessionWorking,
  preWorkAgent
} from './mobile-structured-agent-session-working'
import { runningStructuredAgentSessionTurnId } from '#shared/agent-session/view/structured-agent-session-live-turn'
import { useMobileStructuredLinkedPrompts } from '../input/prompts/mobile-structured-linked-prompts'
import { projectStructuredQuestion } from '../input/prompts/mobile-structured-agent-prompts'
import { useMobileStructuredPermission } from '../input/prompts/use-mobile-structured-permission'
import type {
  MobileStructuredAgentSessionArgs,
  StructuredMobileSession
} from './mobile-structured-agent-session-contract'
import { useMobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'
import { useMobileStructuredAgentState } from './use-mobile-structured-agent-state'
import { useMobileStructuredStopPress } from '../composer/delivery/use-mobile-structured-stop-press'
import { queuedMessageControlHostFlags } from './mobile-structured-agent-session-host-support'
import { useMobileStructuredSessionHostContext } from './use-mobile-structured-session-host-execution'
import { useMobileStructuredHarnessSwitch } from './use-mobile-structured-harness-switch'
import { queuedAgentSwitch } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { structuredAgentSessionQueueSendsNext } from '#shared/agent-session/view/structured-agent-session-queue-sends-next'
import { useMobileStructuredPromptResponses } from '../input/prompts/use-mobile-structured-prompt-responses'
import { useMobileStructuredAgentOptions } from '../input/session-options/use-mobile-structured-agent-options'
import { useMobileStructuredAccountUsage } from '../usage/use-mobile-structured-account-usage'
import { useHostModelCatalogCache } from '../input/session-options/mobile-host-model-catalog-query'
import { useMobileStructuredCommandController } from '../composer/commands/use-mobile-structured-command-controller'
import { useMobileStructuredSessionOptionStamp } from '../input/session-options/use-mobile-structured-session-option-stamp'
import { useMobileStructuredAgentTurnTiming } from '../transcript/ingestion/use-mobile-structured-agent-turn-timing'
import { useMobileStructuredRequestCancel } from './mobile-structured-agent-session-cancel'
import { useMobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'
import { useMobileStructuredSendWithOutcome } from '../composer/delivery/use-mobile-structured-send-with-outcome'
import { useMobileStructuredQueuedMessageControls } from '../input/queued-messages/use-mobile-structured-queued-message-controls'
import { useMobileStructuredBackgroundTasks } from '../input/tasks/use-mobile-structured-background-tasks'
import { useMobileStructuredSends } from '../composer/delivery/use-mobile-structured-sends'
import { useMobileStructuredSendRecorded } from '../composer/delivery/mobile-structured-send-recorded-read'
import { useMobileNativeChatQueueFollowUps as useQueueFollowUps } from '../preferences/use-mobile-native-chat-queue-follow-ups'
import { useMobileStructuredStopOffer } from '../composer/delivery/use-mobile-structured-stop-offer'
import { currentGoalStopRecovery } from '#shared/agent-session/view/structured-agent-session-stop-control'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { useMobileStructuredTurnIndicator } from '../transcript/ingestion/use-mobile-structured-turn-indicator'
import { useMobileStructuredContextUsage } from '../composer/commands/use-mobile-structured-context-usage'
import { useMobileStructuredInterruptedContinue } from '../composer/delivery/use-mobile-structured-interrupted-continue'
import {
  useMobileStructuredThreadGoal,
  useMobileStructuredThreadGoalSend
} from '../input/tasks/use-mobile-structured-thread-goal'
import { useMobileStructuredTranscript } from '../transcript/ingestion/use-mobile-structured-transcript'
import { useMobileStreamedReply } from '../transcript/ingestion/mobile-streamed-reply'
import { useMobileStructuredMcpPanel } from '../mcp/use-mobile-structured-mcp-panel'
import { useMobileStructuredAgentRewind } from './use-mobile-structured-agent-rewind'
import { useMobileNativeChatUsageLimit } from '../status/use-mobile-native-chat-usage-limit'

export function useMobileStructuredAgentSession(
  args: MobileStructuredAgentSessionArgs
): StructuredMobileSession {
  const { agent, client, pairedHostClient: paired, connected, sessionId, enabled } = args
  const { sourceIdentity = '', onSendError, hostSupport, onCommandsChanged } = args
  const queueCapable = hostSupport?.queuedMessages === true
  const online = enabled && connected
  const queueFollowUps = useQueueFollowUps(client, online, sessionId, paired, enabled, args.botChat)
  const sessionKey = structuredChatTranscriptIdentity(sourceIdentity, sessionId)
  const statusFeedEnabled = online && hostSupport?.statusFeed === true
  const { effectiveAgent, stagedTargetSelection, hostStopping } =
    useMobileStructuredSessionHostContext({
      ...args,
      enabled: statusFeedEnabled,
      fallbackAgent: agent
    })
  const commandPendingRef = useRef(false)
  const stateArgs = { client, sessionId, sessionKey, enabled, connected, onCommandsChanged }
  const sendsOpen = useRef(false)
  const mayHold = useCallback(
    () => args.holdsStreamedReply === true && !sendsOpen.current,
    [args.holdsStreamedReply]
  )
  const sessionState = useMobileStructuredAgentState(
    stateArgs,
    args.showsPromptSuggestions,
    mayHold
  )
  const { state, stateRef, queuedMessages, savedAt } = sessionState
  const common = { ...stateArgs, stateRef, onSendError, hostSupport }
  const agentName = useMobileTuiAgentLabel(effectiveAgent)
  const mutate = useMobileStructuredAgentMutate({ ...common, ...(agentName && { agentName }) })
  const turnId = runningStructuredAgentSessionTurnId(state)
  const options = useMobileStructuredAgentOptions({
    ...common,
    agent: effectiveAgent,
    modelCatalogCache: useHostModelCatalogCache({
      hostId: args.hostId,
      client,
      agent: effectiveAgent,
      enabled
    }),
    fence: state.fence,
    mutate,
    onOptionError: onSendError,
    optionStamp: useMobileStructuredSessionOptionStamp({
      client,
      sessionId,
      enabled: statusFeedEnabled
    }),
    turnId,
    hasTurn: state.latestTurn != null || state.submissions.length > 0,
    unloadedTurnRevisions: state.unloadedTurnRevisions
  })
  const { contextUsageSupport, accountUsageReported, ...optionFields } = options

  const linked = useMobileStructuredLinkedPrompts(sessionState, args, sessionKey)
  const { approvalPrompt, questionPrompt } = linked
  // The read starts a commit after the chat shows, which is part of the same wait.
  const status = online && state.status === 'idle' ? 'loading' : state.status

  const isWorking = mobileStructuredAgentSessionWorking(state)
  // A new send also waits behind a queued one the host holds.
  const sendsWait = isWorking || state.nextQueuedMessageId != null
  const sends = useMobileStructuredSends({
    ...common,
    cursor: state.cursor,
    submissions: state.submissions,
    queuedMessages,
    sendsWait,
    confirmRecorded: useMobileStructuredSendRecorded(client, sessionId, hostSupport)
  })
  const optimistic = sends.optimistic
  // An open send settles on the journal's cursor, which a held state leaves behind.
  useLayoutEffect(() => {
    sendsOpen.current = optimistic.length > 0 || sends.queueing.length > 0 || sends.unconfirmed
  }, [optimistic, sends.queueing, sends.unconfirmed])
  const transcript = useMobileStructuredTranscript(effectiveAgent, state, optimistic, sessionKey)
  const { clearing, transcriptItems, messages, receipts } = transcript
  const timing = useMobileStructuredAgentTurnTiming({ ...state, items: transcriptItems }, turnId)
  const streamedReply = useMobileStreamedReply(args.holdsStreamedReply === true, {
    sessionState,
    sessionKey: enabled ? sessionKey : null,
    transcript,
    turnJournal: timing.turnJournal
  })
  const backgroundTasks = useMobileStructuredBackgroundTasks({
    sessionKey,
    state,
    turnId,
    connected,
    mutate
  })
  const queueSendsNext = structuredAgentSessionQueueSendsNext(state, {
    agent: effectiveAgent ?? undefined,
    isWorking,
    isMonitoring: backgroundTasks.view.isMonitoring
  })
  const harnessSwitchBase = useMobileStructuredHarnessSwitch({
    ...args,
    sessionKey,
    activeAgent: effectiveAgent,
    stagedTargetSelection,
    mutate
  })
  const stopPress = useMobileStructuredStopPress(sessionKey)
  const { canStop: canStopTurn, sendsOut } = useMobileStructuredStopOffer({
    sessionKey,
    turnId,
    isWorking,
    stopsConversation: hostSupport?.conversationStop === true
  })
  const goalStop =
    !canStopTurn && online && savedAt === null && effectiveAgent === 'gajae-code'
      ? currentGoalStopRecovery(rowsBesideStreamedText(state.items), state.fence)
      : undefined
  const canStop = canStopTurn || goalStop !== undefined
  const turnIndicator = useMobileStructuredTurnIndicator({
    state,
    turnId,
    isWorking,
    canStop,
    hostStopping,
    stopPressed: stopPress.pressed,
    queueCapable,
    queueFollowUps: queueFollowUps || options.steering === 'queue',
    queueSendsNext,
    switchesAgent: Boolean(harnessSwitchBase.pickedTargetSelection)
  })
  const goal = useMobileStructuredThreadGoal(args, state, {
    sessionKey,
    report: options.threadGoalSupport,
    turnId,
    workingStartedAt: timing.workingStartedAt,
    working: sendsWait,
    mutate,
    commands: useMobileStructuredCommandController(options)
  })
  const mcp = useMobileStructuredMcpPanel(args, sessionKey, goal.commands)
  const sendWithOutcomeUngated = useMobileStructuredSendWithOutcome({
    ...common,
    ...sends,
    agent: effectiveAgent,
    queueCapable,
    queueFollowUps: queueFollowUps || options.steering === 'queue',
    commandsWait: queueCapable && hostSupport?.queuedCommands === true,
    stopping: turnIndicator.stopping,
    commandPending: commandPendingRef,
    onClearSent: transcript.onClearSent,
    sendsOut,
    controller: mcp.commands,
    sessionCommands: args.sessionCommands,
    queueSendsNext,
    sendSelection: options.sendSelection,
    targetSelection: harnessSwitchBase.targetSelection,
    preserveHostStagedTarget:
      hostSupport?.stagedTargetSelection === true && harnessSwitchBase.targetSelection === undefined
  })
  const rewindState = useMobileStructuredAgentRewind({
    ...args,
    state,
    stateRef,
    options,
    turnId,
    backgroundTasks,
    sendsOut,
    commandPendingRef,
    queuedMessages,
    send: sendWithOutcomeUngated
  })
  useMobileStructuredThreadGoalSend(goal.sendRef, rewindState.sendWithOutcome)
  const promptResponses = useMobileStructuredPromptResponses({
    ...common,
    approvalItemId: approvalPrompt?.itemId,
    questionItemId: questionPrompt?.itemId,
    mutate,
    questionAnswersSupported: hostSupport?.questionAnswers ?? null,
    composer: { send: rewindState.sendWithOutcome, append: args.appendComposerText },
    sendFollowUp: options.steering === 'inject' ? turnIndicator.sendFollowUp : null
  })
  const busy = isWorking || queueSendsNext
  const liveQueue = online && state.status === 'ready' && savedAt === null
  const queued = useMobileStructuredQueuedMessageControls({
    ...args,
    ...queuedMessageControlHostFlags(hostSupport),
    appendComposerText: args.appendComposerText,
    sessionKey,
    chatAgent: effectiveAgent ?? undefined,
    agentName,
    journalItems: state.items,
    transcriptShown: messages.length > 0,
    queueCurrent: state.status !== 'loading' && savedAt === null,
    nextWhileMonitoring:
      liveQueue && backgroundTasks.view.isMonitoring ? state.nextQueuedMessageId : null,
    commandStop: { state, stateRef },
    batchWorking: sendsWait,
    batchTurn: { turnId, queueSendsNext, sendsOut, sends },
    batchPromptOpen: approvalPrompt !== null || questionPrompt !== null,
    batchStopping: turnIndicator.stopping,
    queuedMessages,
    queueing: sends.queueing,
    queuePause: sessionState.queuePause,
    submissions: state.submissions,
    agentWorking: isWorking,
    chatActive: enabled,
    enabled: online,
    mutate
  })
  const requestCancel = useMobileStructuredRequestCancel(common)

  const attentionRead = useMobileChatAttentionReadState({
    client,
    sessionId,
    supported: hostSupport?.phoneAttentionAck === true,
    online,
    state,
    savedAt
  })

  return {
    ...optionFields,
    attentionRead,
    journal: { items: state.items, submissions: state.submissions },
    contextUsage: useMobileStructuredContextUsage(state, contextUsageSupport),
    visualSource: useMobileNativeChatVisualSource(client, sessionId),
    ...useMobileStructuredAsyncQuestions(args, state.epoch),
    imagePreviewsByMessageId: sends.imagePreviewsByMessageId,
    submissions: state.submissions,
    session: {
      itemNavigation: savedAt === null ? linked.navigation : null,
      messages,
      askers: state.askers,
      status,
      transcriptLoading: status === 'loading' || savedAt !== null,
      ...useMobileStructuredReadError(state, sessionState.retryRead),
      clearing,
      hasMore: state.hasOlder && sessionState.olderPages !== 'unavailable' && !clearing,
      olderPages: sessionState.olderPages,
      loadEarlier: sessionState.loadEarlier,
      savedAt
    },
    isWorking: busy,
    canStop,
    sendFollowUp: turnIndicator.sendFollowUp ?? null,
    turnId,
    turnIndicator,
    ...timing,
    ...rewindState,
    holdUnconfirmed: sends.holdUnconfirmed,
    cancel: () => void stopPress.track(() => requestCancel(undefined, goalStop)),
    cancelPrompt: (prompt?: { itemId: string; expectedRevision: number }) =>
      requestCancel(prompt ?? linked.promptIdentity),
    receipts,
    streamedReply,
    actionablePromptIds: state.actionablePromptIds,
    permission: useMobileStructuredPermission(approvalPrompt, { ...args, sessionKey, agentName }),
    question: projectStructuredQuestion(questionPrompt, sessionKey),
    ...promptResponses,
    queued,
    commandRefusalCauses: useMemo(
      () => ({
        working: turnId !== null || queueSendsNext,
        prompt: approvalPrompt !== null || questionPrompt !== null
      }),
      [approvalPrompt, questionPrompt, queueSendsNext, turnId]
    ),
    backgroundTasks,
    interruptedContinue: useMobileStructuredInterruptedContinue(
      { client, sessionId, sessionKey, hostSupport, ...state },
      sendsWait
    ),
    threadGoal: goal.threadGoal,
    mcpPanel: mcp.mcpPanel,
    accountUsage: useMobileStructuredAccountUsage(args, accountUsageReported),
    usageLimit: useMobileNativeChatUsageLimit(args, state, {
      busy: sendsWait || sendsOut.sending(),
      send: rewindState.sendWithOutcome
    }),
    unresolvedFailureRows: useMobileUnresolvedFailureRows(state.items),
    startFailureId: useMobileStartFailureId(state, {
      client,
      sessionId,
      enabled: statusFeedEnabled
    }),
    promptSuggestion: sessionState.promptSuggestion,
    preWorkAgent: preWorkAgent(sessionState, transcript, busy, queued, harnessSwitchBase),
    harnessSwitch: {
      ...harnessSwitchBase,
      queuedSwitchAgent: queuedAgentSwitch(queued.cards)?.agent ?? null
    }
  }
}
