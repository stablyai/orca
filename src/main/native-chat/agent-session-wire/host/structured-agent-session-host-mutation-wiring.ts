import {
  rebindKeptStructuredAgentSessionAgent,
  retryKeptStructuredAgentSessionAgent
} from '../startup/structured-agent-session-kept-agent'
import {
  cancelStructuredAgentSessionTurn,
  respondToStructuredAgentSessionPrompt,
  setStructuredAgentSessionOption,
  changeStructuredAgentSessionThreadGoal
} from '../operations/structured-agent-session-host-mutations'
import type { ChatStopSurface } from '../operations/structured-agent-session-chat-stop'
import { setStructuredAgentSessionTargetSelection } from '../operations/structured-agent-session-target-selection'

import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { RemovedStatusSession } from '../observations/structured-agent-session-status-feed-deps'
import type {
  SetUserConversationName,
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionConversationLifetime
} from './structured-agent-session-host-types'
import { readStructuredAgentSessionOptions } from '../options/structured-agent-session-options-read'
import { applyStructuredAgentSessionLaunchOptionsBatch } from '../options/structured-agent-session-launch-options'

import type { StructuredAgentSessionOptionsReader } from '../options/structured-agent-session-resting-options'
import { IN_PROCESS_OPTIONS_READER } from '../options/structured-agent-session-option-observation'
import { approveStructuredAutoReviewDenial } from '../operations/structured-auto-review-approval'
import { settleStructuredAgentSessionLateDispatch } from '../operations/structured-agent-session-late-dispatch'
import {
  interruptStructuredSessionTurn,
  structuredSessionSupportsTurnInterrupt
} from '../operations/structured-agent-session-turn-interrupt'
import * as agentStart from '../startup/structured-agent-session-agent-start'
import { joinClosingStructuredAgentSessionChild } from '../termination/structured-agent-session-child-close'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import { compareAgentJournalItems } from '../../../../shared/agent-session/journal/agent-session-journal-position'
import type { AgentSessionCloudWorkers } from '#shared/agent-session/lifecycle/records/agent-session-person-choices'
import type { AgentSessionRewindParams } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { rewindStructuredAgentSession } from '../rewind/structured-agent-session-rewind'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'

import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import type * as conversation from '../delivery/structured-agent-session-host-delivery'
import type { StructuredAgentSessionHostRuntimeState } from './structured-agent-session-host-runtime-state'
import { showLeftOutMail } from '../delivery/structured-agent-session-queued-publication'
import type { wireStructuredAgentSessionQueuedMessages } from '../delivery/structured-agent-session-queued-wiring'
import type { StructuredAgentSessionRewindCheckpoints } from '../../checkpoints/rewind-checkpoint-host'

type Inputs = {
  deps: StructuredAgentSessionHostDeps
  sessions: StructuredAgentSessionConversations
  lifetime: StructuredAgentSessionConversationLifetime
  clientDelivery: StructuredAgentSessionClientDelivery
  conversationDelivery: conversation.StructuredAgentSessionConversationDelivery
  queued: ReturnType<typeof wireStructuredAgentSessionQueuedMessages>
  runtimeState: StructuredAgentSessionHostRuntimeState
  attachContext: () => StructuredAgentSessionAttachContext
  serialize: StructuredAgentSessionMutationContext['serialize']
  trackProviderOperation: NonNullable<
    StructuredAgentSessionMutationContext['trackProviderOperation']
  >
  now: () => number
  rewindCheckpoints?: StructuredAgentSessionRewindCheckpoints
}

/** What mutation operations read, plus the host-only status writes the delegates need. */
type HostMutationContext = StructuredAgentSessionMutationContext &
  Pick<
    StructuredAgentSessionClientDelivery,
    'removeStatus' | 'publishRecordNotes' | 'publishStatus' | 'reobserveTurnEnd'
  >

export function createStructuredAgentSessionHostMutationContext(
  input: Inputs
): HostMutationContext {
  const { signal } = input.lifetime
  const beganBeforeShutdown = !signal.aborted
  return {
    deps: input.deps,
    sessions: input.sessions,
    publish: (sessionId, journal) => input.clientDelivery.subscribers.publish(sessionId, journal),
    publishConversationName: (sessionId) => {
      const record = input.deps.store.getRecord(sessionId)
      if (input.deps.conversationNaming && record) {
        input.deps.conversationNaming.publishName(record.location.workspaceId, sessionId)
      } else {
        input.clientDelivery.publishConversationName(sessionId)
      }
    },
    clearPromptSuggestion: (sessionId) =>
      input.clientDelivery.subscribers.promptSuggestions.publish(sessionId, null),
    conversation: input.lifetime.conversation,
    readChildWork: input.clientDelivery.readChildWork,
    publishChildWork: (sessionId, evidence) =>
      input.clientDelivery.publishChildWork(
        sessionId,
        evidence,
        input.runtimeState.currentEventSink(sessionId)?.sink
      ),
    publishWorkChanged: (sessionId) => input.clientDelivery.publishGenerationEnded(sessionId),
    publishRecordNotes: input.clientDelivery.publishRecordNotes,
    reobserveTurnEnd: input.clientDelivery.reobserveTurnEnd,
    publishStatus: input.clientDelivery.publishStatus,
    removeStatus: input.clientDelivery.removeStatus,
    sealEventSink: (sessionId) => input.runtimeState.sealEventSink(sessionId),
    captureChildWorkStops: input.clientDelivery.captureChildWorkStops,
    childWorkOpen: input.clientDelivery.childWorkOpen,
    childWorkIncomplete: input.clientDelivery.childWorkIncomplete,
    serialize: input.serialize,
    openConversation: (sessionId) => {
      // A send queued ahead of child eviction still owns the serialized journal.
      if (beganBeforeShutdown && signal.aborted) {
        const open = input.sessions.get(sessionId)
        if (open?.child && !open.child.close) {
          return Promise.resolve(open)
        }
      }
      return input.conversationDelivery.open(sessionId, { signal })
    },
    claimAgent: (sessionId, callerKey) =>
      agentStart.claimOperationStart(input.attachContext(), sessionId, callerKey),
    startFlights: input.runtimeState.startFlights,
    startupAttempts: input.runtimeState.startupAttempts,
    deliveryOrder: input.runtimeState.deliveryOrder,
    trackProviderOperation: input.trackProviderOperation,
    joinChildClose: (sessionId) =>
      joinClosingStructuredAgentSessionChild(input.attachContext(), sessionId),
    readStopping: input.clientDelivery.readStopping,
    readStatusSummary: input.clientDelivery.readStatusSummary,
    wakeDelivery: (sessionId) => input.conversationDelivery.loop.wake(sessionId),
    awaitDelivery: (sessionId) => input.conversationDelivery.loop.wake(sessionId),
    stopAgent: (sessionId, ending) => input.lifetime.stopAgent(sessionId, ending),
    wakeQueuedDrain: (sessionId) => input.queued.drain.schedule(sessionId),
    publishLeftOut: (sessionId) => {
      const journal = input.sessions.get(sessionId)?.journal
      if (journal && showLeftOutMail(journal)) {
        input.clientDelivery.subscribers.deliverFrames(sessionId, journal)
      }
    },
    acquireAborts: input.runtimeState.acquireAborts,
    now: input.now,
    ...((input.rewindCheckpoints ?? input.deps.rewindCheckpoints)
      ? { rewindCheckpoints: input.rewindCheckpoints ?? input.deps.rewindCheckpoints }
      : {})
  }
}

/** Resolve context per call so moved maps/fences cannot become stale closures. */
export function structuredAgentSessionMutationDelegates(
  context: () => HostMutationContext,
  attachContext: () => StructuredAgentSessionAttachContext
) {
  const setUserConversationName: SetUserConversationName = (...args) =>
    context().deps.conversationNaming?.setUserName(...args) ?? Promise.resolve(null)
  return {
    cancel: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof cancelStructuredAgentSessionTurn>[2],
      surface?: ChatStopSurface
    ) => cancelStructuredAgentSessionTurn(context(), caller, params, surface),
    supportsTurnInterrupt: (sessionId: string): boolean => {
      const { deps } = context()
      return structuredSessionSupportsTurnInterrupt(deps.store, deps.adapter, sessionId)
    },
    interruptTurn: (
      sessionId: string,
      currentWork: Parameters<typeof interruptStructuredSessionTurn>[0]['currentWork'],
      turnId?: string,
      acknowledgedTurnId?: string
    ) => {
      const { sessions, deps } = context()
      return interruptStructuredSessionTurn({
        sessions,
        adapter: deps.adapter,
        currentWork,
        sessionId,
        turnId,
        acknowledgedTurnId
      })
    },
    respondToPrompt: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof respondToStructuredAgentSessionPrompt>[2]
    ) => respondToStructuredAgentSessionPrompt(context(), caller, params),
    approveAutoReviewDenial: (sessionId: string, itemId: string) =>
      approveStructuredAutoReviewDenial(context(), sessionId, itemId),
    setOption: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof setStructuredAgentSessionOption>[2]
    ) => setStructuredAgentSessionOption(context(), caller, params),
    setTargetSelection: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof setStructuredAgentSessionTargetSelection>[2]
    ) => setStructuredAgentSessionTargetSelection(context(), caller, params),
    applyLaunchOptionsBatch: (
      sessionIds: readonly string[],
      input: Parameters<typeof applyStructuredAgentSessionLaunchOptionsBatch>[2]
    ) => applyStructuredAgentSessionLaunchOptionsBatch(context(), sessionIds, input),
    changeThreadGoal: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof changeStructuredAgentSessionThreadGoal>[2]
    ) => changeStructuredAgentSessionThreadGoal(context(), caller, params),
    rewind: (caller: StructuredAgentSessionCaller, params: AgentSessionRewindParams) =>
      rewindStructuredAgentSession(context(), attachContext(), caller, params),
    rebindKeptAgent: (sessionId: string) =>
      rebindKeptStructuredAgentSessionAgent(
        context().conversation,
        attachContext(),
        sessionId,
        agentStart.startStructuredAgentSessionAgentForOperation
      ),
    reattachKept: (
      sessionId: string,
      open: StructuredAgentSessionHostSession,
      wanted: () => boolean
    ) =>
      retryKeptStructuredAgentSessionAgent(
        attachContext(),
        sessionId,
        open,
        wanted,
        agentStart.startStructuredAgentSessionAgentForOperation
      ),
    // Only in-process readers omit client identity.
    readOptions: (
      sessionId: string,
      reader: StructuredAgentSessionOptionsReader = IN_PROCESS_OPTIONS_READER
    ) => readStructuredAgentSessionOptions(context(), sessionId, reader),
    regenerateConversationName: (sessionId: string): boolean =>
      context().deps.conversationNaming?.regenerate(sessionId) ?? false,
    setUserConversationName,
    /** Skip on an async question card: saved on the chat, so every device and the status agree.
     *  Only moves forward: a device that has not loaded the newest question cannot bring it back. */
    skipAsyncQuestions: async (sessionId: string, itemId: string) => {
      // Opening serializes on this chat too, so it runs before the write takes the slot.
      await context().conversation(sessionId)
      return context().serialize(sessionId, async () => {
        const { deps, sessions, reobserveTurnEnd } = context()
        const reads = sessions.get(sessionId)?.journal.reads
        if (!reads) {
          return
        }
        const saved = deps.store.getRecord(sessionId)?.asyncQuestionsSkippedThrough
        const [previous, next] = await Promise.all([
          saved === undefined ? undefined : reads.item(saved),
          reads.item(itemId)
        ])
        if (!next || (previous && compareAgentJournalItems(previous, next) >= 0)) {
          return
        }
        await deps.store.setPersonChoice(sessionId, { kind: 'skip-async-questions', itemId })
        // Whoever waits on the skipped question decides again.
        void reobserveTurnEnd(sessionId)
      })
    },
    setCloudWorkers: async (sessionId: string, value: AgentSessionCloudWorkers): Promise<void> => {
      await context().conversation(sessionId)
      return context().serialize(sessionId, async () => {
        await context().deps.store.setPersonChoice(sessionId, { kind: 'cloud-workers', value })
        context().publishStatus(sessionId)
      })
    },
    settleLateDispatch: (input: Parameters<typeof settleStructuredAgentSessionLateDispatch>[1]) =>
      settleStructuredAgentSessionLateDispatch(context(), input),
    removeStatus: (sessions: readonly RemovedStatusSession[]) => context().removeStatus(sessions)
  }
}
