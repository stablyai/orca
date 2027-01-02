import { useCallback } from 'react'
import { useQueuedMessageEditTransport } from '../../queue/editing/use-queued-message-edit-transport'
import { useNativeChatViewGuardRef } from '../../pane/ownership/native-chat-view-memory'
import type { StructuredAgentSessionViewArgs } from './structured-agent-session-view-contract'
import { useStructuredAgentSessionCommandMenu } from '../../composer/pickers/structured-agent-session-command-refresh'
import { useQueuedMessageIds } from '../../queue/use-structured-agent-session-queue-actions'
import { useStructuredAgentSessionSendOptions } from './delivery/use-structured-agent-session-send-options'
import { useStructuredAgentSessionSends } from './delivery/use-structured-agent-session-sends'
import { useStructuredAgentSessionCommandWrite } from './writes/use-structured-agent-session-command-write'
import { structuredAgentSessionSendQueues } from '../../queue/structured-agent-session-queue-request'
import {
  nativeChatQueueFollowUps,
  nativeChatSendFollowUp
} from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useStructuredLegacyLaunchStop } from '@/lib/agent-session/launch/structured-agent-session-legacy-launch-stop'
import {
  useStructuredAgentSessionHostCapability,
  useStructuredAgentSessionHostQueuesCommands,
  useStructuredAgentSessionHostQueuesMessagesState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { structuredAgentSessionStopControl } from '../../../../../../shared/agent-session/view/structured-agent-session-stop-control'
import type { AgentSessionPromptResponse } from '../../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  respondToStructuredAgentSessionPrompt,
  cancelStructuredAgentSessionPrompt
} from '../../prompts/structured-agent-session-prompt-response'
import {
  pendingStructuredSessionPrompts,
  type StructuredPromptItem
} from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { useNativeChatHostClockOffset } from '../../conversation/turns/native-chat-host-clock-context'
import { useStructuredAgentSessionTransportState } from './use-structured-agent-session-transport-state'
import {
  stopStructuredAgentSessionBackgroundTask,
  useStructuredAgentSessionStop
} from './writes/use-structured-agent-session-stop'
import { useStructuredAgentSessionTransport } from './use-structured-agent-session-transport'
import { useStructuredAgentSessionOptions } from '../options/structured/use-structured-agent-session-options'
import { useStructuredAgentSessionThreadGoal } from '../goals/use-structured-agent-session-thread-goal'
import { useStructuredAgentSessionContextUsage } from '../../usage/use-structured-agent-session-context-usage'
import { useStructuredAgentSessionRailOutline } from '../../viewport/rail/use-structured-agent-session-rail-outline'
import { useStructuredAgentSessionQueuedMessages } from '../../queue/use-structured-agent-session-queued-messages'
import { structuredConversationCommandRunner } from './writes/structured-conversation-command-send'
import { useSharedBotHeldMessages } from './delivery/shared-bot-held-messages'
import { hostStatesTurnScopes } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { queuedMessagesBlockRewind } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { useStructuredAgentSessionRewind } from '../../messages/actions/use-structured-agent-session-rewind'
import { AGENT_SESSION_INTERRUPT_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import { agentInterruptsForMessage } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { useStructuredAgentSessionTranscript } from './use-structured-agent-session-transcript'
import { readStreamedTranscript } from './read/streamed-reply-hold'

export function useStructuredAgentSession(
  args: StructuredAgentSessionViewArgs &
    Pick<
      Parameters<typeof useStructuredAgentSessionOptions>[0],
      'onProviderObserved' | 'providerSwitchFence'
    >
) {
  const {
    agent,
    hostStopping = false,
    launch,
    providerStarting = false,
    queueFollowUps = nativeChatQueueFollowUps(null),
    sessionId,
    target,
    transportEnabled = true
  } = args
  const agentsVersion = useHostStructuredAgentsVersion()
  const executionHostId = getRuntimeTargetHostId(target)
  const agentName = recomputeOn([agentsVersion], () => structuredAgentLabel(agent, executionHostId))
  const held = useSharedBotHeldMessages(target, sessionId)
  const {
    owner,
    state,
    stateRef,
    readCurrent,
    catchUpFailed,
    loadingOlder,
    olderHistoryGeneration,
    initialHistoryAutoLoad,
    loadOlder,
    retainHistory,
    trimHistory,
    keepPageFrom,
    mutate,
    write,
    admit,
    capturePresentation,
    providerVisible,
    readVisible
  } = useStructuredAgentSessionTransport({
    sessionId,
    target,
    isVisible: args.isVisible,
    enabled: transportEnabled,
    readable: held.readable,
    agentName,
    ...(args.holdsStreamedReply ? { holdsStreamedReply: true } : {})
  })
  const commandMenu = useStructuredAgentSessionCommandMenu(target, sessionId, readVisible, agent)
  // Kept with the tab: a command still in flight from a released view refuses a second one here.
  // Kept with the chat tab for this conversation and deleted when it settles, so replacements never pile up.
  const commandPending = useNativeChatViewGuardRef('command-pending', false)
  const legacyLaunchStop = useStructuredLegacyLaunchStop(sessionId)
  const transportState = useStructuredAgentSessionTransportState(state, transportEnabled, agent)
  const hostClockOffsetMs = useNativeChatHostClockOffset(
    transportEnabled && target.kind === 'environment' ? state.hostClock : null
  )
  const readOptions = args.readComposerOptions !== false
  const options = useStructuredAgentSessionOptions({
    agent,
    sessionId,
    target,
    transportEnabled,
    isVisible: args.isVisible && readOptions,
    providerVisible: providerVisible && readOptions,
    providerStarting,
    ...(args.providerRunning ? { providerRunning: true } : {}),
    ...(args.hostOptionStamp ? { hostOptionStamp: args.hostOptionStamp } : {}),
    ...(args.onProviderObserved ? { onProviderObserved: args.onProviderObserved } : {}),
    ...(args.providerSwitchFence !== undefined
      ? { providerSwitchFence: args.providerSwitchFence }
      : {}),
    fence: state.fence,
    turnId: transportState.turnId,
    hasTurn: transportState.latestTurn != null || transportState.submissions.length > 0,
    unloadedTurnRevisions: state.unloadedTurnRevisions,
    mutate,
    capturePresentation,
    ...(launch ? { launch } : {})
  })
  // Only a capable host may see `delivery`; a card any host publishes shows, with its actions.
  const queueCapability = useStructuredAgentSessionHostQueuesMessagesState(target)
  const queuedMessageIds = useQueuedMessageIds(transportState.queuedMessages)
  const stopControl = useStructuredAgentSessionStop({
    sessionId,
    target,
    transportState,
    hostStopping,
    mutate
  })
  const prompts = pendingStructuredSessionPrompts(transportState)
  const isWorking = transportState.isWorking || transportState.queueSendsNext
  // Resolved per send, so a send's alternate flips the setting before the queue's own rules.
  // Harnesses whose steer cancels the active turn always queue plain follow-ups instead of interrupting.
  const queue = {
    capability: queueCapability,
    followUpsQueue: queueFollowUps || options.agentSteerInterrupts,
    isWorking,
    stopping: stopControl.stopping,
    session: transportState,
    prompts
  }
  const sends = useStructuredAgentSessionSends({
    sessionId,
    target,
    activeAgent: agent,
    // Never held for an in-doubt rewind: the host recovers it on the next send.
    fence: transportState.fence,
    cursor: state.cursor,
    submissions: transportState.submissions,
    queuedMessageIds,
    queuedMessages: transportState.queuedMessages,
    queue,
    historyLoaded: transportEnabled && state.status === 'ready',
    isWorking: transportState.isWorking,
    stopping: stopControl.stopping,
    sendSelection: useStructuredAgentSessionSendOptions(args, options.sendSource)
  })

  const usage = useStructuredAgentSessionContextUsage(
    transportState,
    options.contextUsage,
    state.epoch
  )

  const contextFloor = options.contextUsage?.contextFloor ?? options.threadGoal?.contextFloor
  const railOutline = useStructuredAgentSessionRailOutline({
    sessionId,
    target,
    state,
    contextFloor,
    enabled: providerVisible && args.readRailOutline !== false
  })

  const sending = sends.pending.some((entry) => entry.phase === 'sending')
  // What the host refuses a rewind behind; a command's own hold is the runner's below.
  const conversationBusy = transportState.conversationBusy || prompts.length > 0 || sending
  const rewind = useStructuredAgentSessionRewind({
    sessionId,
    target,
    composerScopeKey: args.composerScopeKey,
    ...args.rewind,
    state,
    support: transportEnabled ? options.rewind : undefined,
    contextFloor,
    blocked:
      conversationBusy ||
      commandPending.current ||
      queuedMessagesBlockRewind(transportState.queuedMessages),
    write,
    capturePresentation
  })
  const streamedFrom = args.holdsStreamedReply && transportEnabled ? owner : null
  const { messages, ...transcript } = useStructuredAgentSessionTranscript({
    target,
    sessionId,
    epoch: state.epoch,
    agentName,
    streamedFrom,
    live: {
      chat: transportState,
      sends: sends.pending,
      isWorking,
      held: held.messages,
      hasOlder: transportEnabled && state.hasOlder,
      loadingOlder: transportEnabled && loadingOlder,
      olderHistoryGeneration,
      transcriptGeneration: state.transcriptGeneration ?? 0,
      loadOlder
    }
  })
  const { streamedReply } = transcript
  const readMessages = useCallback(
    () => (streamedReply ? readStreamedTranscript(streamedReply).messages : messages),
    [messages, streamedReply]
  )
  const send = (...input: Parameters<typeof sends.send>) =>
    // Legacy: an older host refuses sends while a command runs; removable once those hosts age out.
    (!commandPending.current || hostStatesTurnScopes(transportState.journalItems)) &&
    rewind.admitsSend() &&
    sends.send(...input)
  const threadGoal = useStructuredAgentSessionThreadGoal({
    journalItems: transportState.journalItems,
    journalEpoch: state.epoch,
    support: options.threadGoal,
    reported: options.reportedThreadGoal,
    write,
    capturePresentation,
    send,
    agent
  })
  const monitoring = transportState.backgroundTasks.isMonitoring
  const liveQueue = transportEnabled && readCurrent && state.status === 'ready'
  const interruptsForMessage =
    useStructuredAgentSessionHostCapability(
      target,
      AGENT_SESSION_INTERRUPT_SEND_RUNTIME_CAPABILITY
    ) &&
    queueCapability === 'supported' &&
    agentInterruptsForMessage(agent) &&
    isWorking &&
    prompts.length === 0 &&
    // Codex would go on with its goal in a turn of its own.
    threadGoal?.goal?.status !== 'active' &&
    !stopControl.stopping
  const interruptableTurnId = interruptsForMessage ? transportState.turnId : null
  const queuedController = useStructuredAgentSessionQueuedMessages({
    ...transportState,
    enabled: queueCapability === 'supported' && transportState.fence !== null,
    // A running turn no longer blocks Send all; background monitoring alone still does.
    batchCurrent: readCurrent && !sending && !monitoring,
    nextWhileMonitoring: liveQueue && monitoring ? state.nextQueuedMessageId : null,
    hasPendingPrompt: prompts.length > 0,
    isWorking,
    chatAgent: agent,
    steerInterrupts: options.sessionSupport.steerInterrupts,
    interruptableTurnId,
    stopping: stopControl.stopping,
    transcriptShown: messages.length > 0,
    // Hidden from the transcript, a queue send on its way reads as sending among the cards.
    sending: sends.pending,
    composerScopeKey: args.composerScopeKey,
    mutate,
    editTransport: useQueuedMessageEditTransport(target, sessionId, write),
    admit,
    capturePresentation
  })
  /** An interrupting send is held as a card first, so a failure leaves it waiting, never lost. */
  const sendOrInterrupt: typeof send = (text, attachments, request) => {
    if (!request?.interrupt || interruptableTurnId === null) {
      return send(text, attachments, request && { ...request, interrupt: undefined })
    }
    let messageId: string | undefined
    const sent = send(text, attachments, {
      ...request,
      onCreated: (id) => {
        messageId = id
        request.onCreated?.(id)
      }
    })
    if (sent !== false && messageId !== undefined) {
      void queuedController.interruptWith?.(messageId)
    }
    return sent
  }
  return {
    epoch: state.epoch,
    /** Whether a live `/clear` is fading the old transcript out, and how many this view drew. */
    contextClear: transcript.contextClear,
    /** The transcript has caught up with the host since this pane last started reading. */
    readCurrent: transportEnabled && readCurrent,
    catchUpFailed,
    rewind,
    // Clear and compact are, like a rewind, for a Member's own chats.
    conversationCommands: rewind.memberReason ? undefined : options.conversationCommands,
    accountUsage: options.accountUsage,
    compactInstructions: options.compactInstructions,
    ...structuredConversationCommandRunner({
      agentName,
      pending: commandPending,
      // A /compact waits in line only where its card renders.
      commandsWait:
        useStructuredAgentSessionHostQueuesCommands(target) && queueCapability === 'supported',
      chat: transportState,
      prompts,
      rewindInFlight: rewind.blockedRef,
      sends: sends.pending,
      items: () => stateRef.current.items,
      onClearSent: transcript.contextClear.onClearSent,
      send: useStructuredAgentSessionCommandWrite(sessionId, write)
    }),
    journalItems: transcript.transcriptItems,
    /** The live tail's rows, while an older window may show instead. */
    liveJournalItems: transportState.journalItems,
    /** Where the live tail's newest reply text is read, for a view that holds `liveJournalItems`. */
    liveRead: streamedFrom,
    liveSubmissions: transportState.submissions,
    /** The host's latest `/clear`, which may sit past the loaded rows. */
    contextFloor,
    /** The options read's word on whether this chat's agent forks; absent until it answers. */
    forkSupport: transportEnabled ? options.forkSupport : undefined,
    /** The host's newest turn record, which places a live turn whose record is not loaded. */
    latestTurn: transportState.latestTurn,
    /** The host's prompts still waiting on the person and its working answer. */
    hostWork: transportState.hostWork,
    /** Client minus host clock, for background work that outlives its turn. */
    hostClockOffsetMs,
    subagentRoster: transportState.subagentRoster,
    askers: transportEnabled ? state.askers : undefined,
    messages,
    /** Reply text past `messages`, for the transcript of a view that holds it. */
    streamedReply: transcript.streamedReply,
    /** The conversation with the reply's newest words, which `messages` may be behind. */
    readMessages,
    status: transportEnabled ? state.status : 'ready',
    /** Last send-return reason; failed reads use readRefusal, never raw read error text. */
    error: sends.error,
    /** The refusal the failed read met, while `status` is `error`. */
    readRefusal: transportEnabled ? state.readRefusal : undefined,
    railOutline: transportEnabled ? railOutline : null,
    ...transcript.paging,
    initialHistoryAutoLoad,
    historyWindow: transcript.historyWindow,
    retainHistory,
    trimHistory,
    keepPageFrom,
    prompts,
    awaitingPromptAuthority: transportState.awaitingPromptAuthority,
    pending: sends.pending,
    /** A shared agent's held messages' lines, under the rows `messages` draws for them. */
    heldNotices: held.notices,
    /** False for a new chat's placeholder: nothing of it is read from its host. */
    readable: held.readable,
    /** A send is out, or a /clear holds sends. */
    sendOut: sends.held || sends.pending.some((e) => e.phase === 'sending' && !e.uploadState),
    /** A session write (such as /clear) holds sends until it finishes. */
    sendsHeld: sends.held,
    /** The journal's rows for sent messages, which carry a rejected message's whole fact. */
    submissions: transcript.submissions,
    send: sendOrInterrupt,
    isWorking,
    sendsWait: transportState.sendsWait,
    queueSendsNext: transportState.queueSendsNext,
    workingStartedAt: transportState.turnTiming.workingStartedAt,
    settledTurns: transportState.turnTiming.settledTurns,
    turnActivity: transportState.turnActivity,
    promptSuggestion: transportState.promptSuggestion,
    backgroundTasks: transportState.backgroundTasks,
    turnId: transportState.turnId,
    fence: transportState.fence,
    ...structuredAgentSessionStopControl({
      published: transportEnabled,
      ...legacyLaunchStop,
      host: stopControl,
      transportState,
      sends: { sending, stopSends: sends.stopSends }
    }),
    stopPressed: stopControl.pressed,
    queuedMessages: queuedController,
    capturePresentation,
    /** A plain send would queue: the host takes it, the setting or a waiting command asks, and no unanswerable prompt blocks it. */
    sendsQueue: structuredAgentSessionSendQueues(queue),
    /** What a plain send does now, and whether its alternate would send any differently. */
    sendFollowUp: nativeChatSendFollowUp((alt) => structuredAgentSessionSendQueues(queue, alt)),
    cancel: (turnId: string | undefined, prompt?: { itemId: string; expectedRevision: number }) =>
      cancelStructuredAgentSessionPrompt(admit(), turnId, prompt),
    stopBackgroundTask: (taskId?: string) =>
      stopStructuredAgentSessionBackgroundTask(mutate, taskId),
    respond: (item: StructuredPromptItem, response: AgentSessionPromptResponse) =>
      respondToStructuredAgentSessionPrompt({ item, response, action: admit() }),
    optionSnapshot: options.optionSnapshot,
    optionSurface: options.optionSurface,
    sessionCommands: transportEnabled ? (state.commands ?? undefined) : undefined,
    ...commandMenu,
    setStructuredOption: options.setStructuredOption,
    /** Why the host's catalog probe says no chat can start here; the chat shows it as a notice. */
    unavailable: options.unavailable,
    threadGoal,
    contextUsage: usage,
    /** Whether this session takes images, by its options report; undefined until it answers. */
    ...options.sessionSupport
  }
}
