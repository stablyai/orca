import { rebindKeptStructuredAgentSessionAgent } from '../startup/structured-agent-session-kept-agent'
import {
  cancelStructuredAgentSessionTurn,
  respondToStructuredAgentSessionPrompt,
  setStructuredAgentSessionOption,
  changeStructuredAgentSessionThreadGoal
} from '../operations/structured-agent-session-host-mutations'
import { setStructuredAgentSessionTargetSelection } from '../operations/structured-agent-session-target-selection'

import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { RemovedStatusSession } from '../observations/structured-agent-session-status-feed-deps'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostDeps,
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
import type { AgentSessionRewindParams } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { rewindStructuredAgentSession } from '../rewind/structured-agent-session-rewind'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'

import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import type * as conversation from '../delivery/structured-agent-session-host-delivery'
import type { StructuredAgentSessionHostRuntimeState } from './structured-agent-session-host-runtime-state'
import type { wireStructuredAgentSessionQueuedMessages } from '../delivery/structured-agent-session-queued-wiring'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { switchStructuredAgentSessionProvider } from '../operations/structured-agent-session-direct-switch'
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

/** What mutation operations read, plus the host-only status removal the delegates expose. */
type HostMutationContext = StructuredAgentSessionMutationContext &
  Pick<
    StructuredAgentSessionClientDelivery,
    'removeStatus' | 'publishStatus' | 'publishRecordNotes'
  > & {
    reconcileLeases: (sessionId?: string) => Promise<unknown>
  }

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
    publishStatus: input.clientDelivery.publishStatus,
    publishRecordNotes: input.clientDelivery.publishRecordNotes,
    reconcileLeases: (sessionId?: string) => input.runtimeState.reconcileLeases(sessionId),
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
    wakeDelivery: (sessionId) => input.conversationDelivery.loop.wake(sessionId),
    awaitDelivery: (sessionId) => input.conversationDelivery.loop.wake(sessionId),
    stopAgent: (sessionId, ending) => input.lifetime.stopAgent(sessionId, ending),
    wakeQueuedDrain: (sessionId) => input.queued.drain.schedule(sessionId),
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
  return {
    cancel: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof cancelStructuredAgentSessionTurn>[2]
    ) => cancelStructuredAgentSessionTurn(context(), caller, params),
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
    // Only in-process readers omit client identity.
    readOptions: (
      sessionId: string,
      reader: StructuredAgentSessionOptionsReader = IN_PROCESS_OPTIONS_READER
    ) => readStructuredAgentSessionOptions(context(), sessionId, reader),
    settleLateDispatch: (input: Parameters<typeof settleStructuredAgentSessionLateDispatch>[1]) =>
      settleStructuredAgentSessionLateDispatch(context(), input),
    switchChatProvider: (
      sessionId: string,
      target: {
        provider: StructuredAgentId
        model?: string
        options?: Readonly<Record<string, string>>
        permissionMode?: string
        keepPermissionMode?: boolean
      }
    ) => switchStructuredAgentSessionProvider(context(), sessionId, target),
    removeStatus: (sessions: readonly RemovedStatusSession[]) => context().removeStatus(sessions)
  }
}

export const delegates = structuredAgentSessionMutationDelegates
