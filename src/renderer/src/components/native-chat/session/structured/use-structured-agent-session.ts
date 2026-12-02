import { useQueuedMessageEditTransport } from '../../queue/editing/use-queued-message-edit-transport'
import { useNativeChatViewGuardRef } from '../../pane/ownership/native-chat-view-memory'
import type { StructuredAgentSessionViewArgs } from './structured-agent-session-view-contract'
import { useStructuredAgentSessionCommandMenu } from '../../composer/pickers/structured-agent-session-command-refresh'
import { useMemo } from 'react'
import { useStructuredAgentSessionSendOptions } from './delivery/use-structured-agent-session-send-options'
import { useStructuredAgentSessionSends } from './delivery/use-structured-agent-session-sends'
import { useStructuredAgentSessionCommandWrite } from './writes/use-structured-agent-session-command-write'
import { structuredAgentSessionSendQueues } from '../../queue/structured-agent-session-queue-request'
import {
  nativeChatQueueFollowUps,
  nativeChatSendFollowUp
} from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useStructuredLegacyLaunchStop } from '@/lib/agent-session/launch/structured-agent-session-legacy-launch-stop'
import {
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
import { useStructuredAgentSessionMessages } from '../../conversation/projection/use-structured-agent-session-messages'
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
import { useStructuredAgentSessionTranscriptPending } from './delivery/use-structured-agent-session-transcript-pending'
import { useSharedBotHeldMessages } from './delivery/shared-bot-held-messages'
import { hostStatesTurnScopes } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { withNativeChatCutTurnNotices } from '../../../../../../shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { useNativeChatContextClearFloor } from '../../conversation/projection/use-native-chat-context-clear-floor'
import { useStructuredAgentSessionRewind } from '../../messages/actions/use-structured-agent-session-rewind'

export function useStructuredAgentSession(args: StructuredAgentSessionViewArgs) {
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
  const held = useSharedBotHeldMessages(target, sessionId)
  const {
    state,
    stateRef,
    readCurrent,
    loadingOlder,
    olderHistoryGeneration,
    initialHistoryAutoLoad,
    loadOlder,
    retainHistory,
    trimHistory,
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
    agentName: structuredAgentLabel(agent)
  })
  const commandMenu = useStructuredAgentSessionCommandMenu(target, sessionId, readVisible)
  // Kept with the tab: a command still in flight from a released view refuses a second one here.
  // Kept with the chat tab for this conversation and deleted when it settles, so replacements never pile up.
  const commandPending = useNativeChatViewGuardRef('command-pending', false)
  const legacyLaunchStop = useStructuredLegacyLaunchStop(sessionId)
  const transportState = useStructuredAgentSessionTransportState(state, transportEnabled)
  const {
    conversationCommands,
    compactInstructions,
    optionSnapshot,
    optionSurface,
    setStructuredOption,
    sendSource,
    unavailable,
    accountUsage,
    threadGoal: threadGoalSupport,
    reportedThreadGoal,
    contextUsage: usageSupport,
    rewind: rewindSupport,
    forkSupport,
    sessionSupport
  } = useStructuredAgentSessionOptions({
    agent,
    sessionId,
    target,
    transportEnabled,
    isVisible: args.isVisible,
    providerVisible,
    providerStarting,
    ...(args.providerRunning ? { providerRunning: true } : {}),
    ...(args.hostOptionStamp ? { hostOptionStamp: args.hostOptionStamp } : {}),
    fence: state.fence,
    turnId: transportState.turnId,
    hasTurn: transportState.latestTurn != null || transportState.submissions.length > 0,
    unloadedTurnRevisions: state.unloadedTurnRevisions,
    mutate,
    capturePresentation,
    ...(launch ? { launch } : {})
  })
  const sendOptions = useStructuredAgentSessionSendOptions(args, sendSource)
  // Only a capable host may see `delivery`; a card any host publishes shows, with its actions.
  const queueCapability = useStructuredAgentSessionHostQueuesMessagesState(target)
  const queuedMessageIds = useMemo(
    () => (transportState.queuedMessages ?? []).map((message) => message.messageId),
    [transportState.queuedMessages]
  )
  const stopControlInput = { sessionId, target, transportState, hostStopping, mutate }
  const stopControl = useStructuredAgentSessionStop(stopControlInput)
  const prompts = pendingStructuredSessionPrompts(transportState)
  const isWorking = transportState.isWorking || transportState.queueSendsNext
  // Resolved per send, so a send's alternate flips the setting before the queue's own rules.
  const queue = {
    capability: queueCapability,
    followUpsQueue: queueFollowUps,
    isWorking,
    stopping: stopControl.stopping,
    session: transportState,
    prompts
  }
  const sends = useStructuredAgentSessionSends({
    sessionId,
    target,
    // Never held for an in-doubt rewind: the host recovers it on the next send.
    fence: transportState.fence,
    cursor: state.cursor,
    submissions: transportState.submissions,
    queuedMessageIds,
    queue,
    historyLoaded: transportEnabled && state.status === 'ready',
    isWorking: transportState.isWorking,
    stopping: stopControl.stopping,
    sendSelection: sendOptions
  })

  const usage = useStructuredAgentSessionContextUsage(transportState, usageSupport, state.epoch)

  const contextFloor = usageSupport?.contextFloor ?? threadGoalSupport?.contextFloor
  const railOutline = useStructuredAgentSessionRailOutline({
    sessionId,
    target,
    state,
    contextFloor,
    enabled: providerVisible
  })

  const { pending } = sends
  const commandWrite = useStructuredAgentSessionCommandWrite(sessionId, write)
  const agentName = structuredAgentLabel(agent)
  const sending = pending.some((entry) => entry.phase === 'sending')
  // What the host refuses a rewind behind; a command's own hold is the runner's below.
  const conversationBusy = transportState.conversationBusy || prompts.length > 0 || sending
  const rewind = useStructuredAgentSessionRewind({
    sessionId,
    target,
    composerScopeKey: args.composerScopeKey,
    ...args.rewind,
    state,
    support: transportEnabled ? rewindSupport : undefined,
    contextFloor,
    // The host also refuses a rewind behind its queued cards, paused ones included.
    blocked: conversationBusy || commandPending.current || queuedMessageIds.length > 0,
    write,
    capturePresentation
  })
  const send = (...input: Parameters<typeof sends.send>) =>
    // Legacy: an older host refuses sends while a command runs; removable once those hosts age out.
    (!commandPending.current || hostStatesTurnScopes(transportState.journalItems)) &&
    rewind.admitsSend() &&
    sends.send(...input)
  const threadGoal = useStructuredAgentSessionThreadGoal({
    journalItems: transportState.journalItems,
    journalEpoch: state.epoch,
    support: threadGoalSupport,
    reported: reportedThreadGoal,
    mutate,
    send,
    agent
  })
  const contextClear = useNativeChatContextClearFloor(state.epoch, transportState.journalItems)
  // Project since the latest /clear and add a notice only for cut turns without an explaining row.
  const transcriptItems = useMemo(
    () => withNativeChatCutTurnNotices(contextClear.rows, { agentName }),
    [agentName, contextClear.rows]
  )
  const messages = useStructuredAgentSessionMessages(
    transcriptItems,
    useStructuredAgentSessionTranscriptPending(transportState, pending, isWorking, held.messages),
    transportState.submissions
  )
  const editTransport = useQueuedMessageEditTransport(target, sessionId, write)
  const queuedController = useStructuredAgentSessionQueuedMessages({
    ...transportState,
    enabled: queueCapability === 'supported' && transportState.fence !== null,
    hasPendingPrompt: prompts.length > 0,
    isWorking,
    stopping: stopControl.stopping,
    transcriptShown: messages.length > 0,
    // Hidden from the transcript, a queue send on its way reads as sending among the cards.
    sending: pending,
    composerScopeKey: args.composerScopeKey,
    mutate,
    editTransport,
    admit,
    capturePresentation
  })
  return {
    epoch: state.epoch,
    /** Whether a live `/clear` is fading the old transcript out, and how many this view drew. */
    contextClear,
    /** The transcript has caught up with the host since this pane last started reading. */
    readCurrent: transportEnabled && readCurrent,
    rewind,
    conversationCommands,
    accountUsage,
    compactInstructions,
    ...structuredConversationCommandRunner({
      agentName,
      pending: commandPending,
      // A /compact waits in line only where its card renders.
      commandsWait:
        useStructuredAgentSessionHostQueuesCommands(target) && queueCapability === 'supported',
      chat: transportState,
      prompts,
      rewindInFlight: rewind.blockedRef,
      sends: pending,
      items: () => stateRef.current.items,
      onClearSent: contextClear.onClearSent,
      send: commandWrite
    }),
    journalItems: transcriptItems,
    /** The host's latest `/clear`, which may sit past the loaded rows. */
    contextFloor,
    /** The options read's word on whether this chat's agent forks; absent until it answers. */
    forkSupport: transportEnabled ? forkSupport : undefined,
    /** The host's newest turn record, which places a live turn whose record is not loaded. */
    latestTurn: transportState.latestTurn,
    /** The host's prompts still waiting on the person and its working answer. */
    hostWork: transportState.hostWork,
    subagentRoster: transportState.subagentRoster,
    messages,
    status: transportEnabled ? state.status : 'ready',
    /** Last send-return reason; failed reads use readRefusal, never raw read error text. */
    error: sends.error,
    /** The refusal the failed read met, while `status` is `error`. */
    readRefusal: transportEnabled ? state.readRefusal : undefined,
    hasOlder: transportEnabled && state.hasOlder,
    railOutline: transportEnabled ? railOutline : null,
    loadingOlder: transportEnabled && loadingOlder,
    olderHistoryGeneration,
    initialHistoryAutoLoad,
    loadOlder,
    retainHistory,
    trimHistory,
    prompts,
    pending,
    /** A shared agent's held messages' lines, under the rows `messages` draws for them. */
    heldNotices: held.notices,
    /** False for a new chat's placeholder: nothing of it is read from its host. */
    readable: held.readable,
    /** A send is out, or a /clear holds sends; the chat takes none until it settles. */
    sendOut: sending || sends.held,
    /** The journal's rows for sent messages, which carry a rejected message's whole fact. */
    submissions: transportState.submissions,
    send,
    isWorking,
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
    optionSnapshot,
    optionSurface,
    sessionCommands: transportEnabled ? (state.commands ?? undefined) : undefined,
    ...commandMenu,
    setStructuredOption,
    /** Why the host's catalog probe says no chat can start here; the chat shows it as a notice. */
    unavailable,
    threadGoal,
    contextUsage: usage,
    /** Whether this session takes images, by its options report; undefined until it answers. */
    ...sessionSupport
  }
}
