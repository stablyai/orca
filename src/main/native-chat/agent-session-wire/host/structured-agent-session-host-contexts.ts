import type * as HostTypes from './structured-agent-session-host-types'
import type { StructuredAgentSessionTaskQueue } from './structured-agent-session-task-queue'
import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import type * as conversation from '../delivery/structured-agent-session-host-delivery'
import type { StructuredAgentSessionHostRuntimeState } from './structured-agent-session-host-runtime-state'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionEventRecovery } from '../termination/structured-agent-session-event-recovery'

export type StructuredAgentSessionHostContextSource = {
  deps: HostTypes.StructuredAgentSessionHostDeps
  tasks: StructuredAgentSessionTaskQueue
  lifetime: HostTypes.StructuredAgentSessionConversationLifetime
  sessions: StructuredAgentSessionConversations
  conversationDelivery: conversation.StructuredAgentSessionConversationDelivery
  runtimeState: StructuredAgentSessionHostRuntimeState
  clientDelivery: StructuredAgentSessionClientDelivery
  eventRecovery: StructuredAgentSessionEventRecovery
  serialize: StructuredAgentSessionTaskQueue['serialize']
  whenPersistedContextUsageReady?: () => Promise<void>
  now: () => number
}

/** Build the host's per-subsystem context views from one live collaborator reader. */
export function createStructuredAgentSessionHostContexts(
  read: () => StructuredAgentSessionHostContextSource
) {
  // Keep inference so publishStatus stays required in the attach-context spread.
  const lifetimeContext = () => {
    const host = read()
    return {
      deps: host.deps,
      runtimeState: host.runtimeState,
      sessions: host.sessions,
      now: () => read().now(),
      publishStatus: host.clientDelivery.publishStatus,
      generationEnded: host.clientDelivery.publishGenerationEnded,
      wakeDelivery: (sessionId: string) => read().conversationDelivery.loop.wake(sessionId),
      endExitedChild: host.eventRecovery.endExitedChildUnderSerialize
    } satisfies HostTypes.StructuredAgentSessionLifetimeContext
  }

  const attachContext = (): HostTypes.StructuredAgentSessionAttachContext => {
    const host = read()
    return {
      ...lifetimeContext(),
      subscribers: host.clientDelivery.subscribers,
      tasks: host.tasks,
      reconcileLeases: (sessionId) => read().runtimeState.reconcileLeases(sessionId),
      serialize: (sessionId, task) => read().serialize(sessionId, task),
      openProviderChild: host.eventRecovery.openProviderChild,
      openConversation: host.conversationDelivery.open,
      trackPendingGoneRunRepair: host.conversationDelivery.pendingGoneRunRepairs.track,
      awaitKeptRun: (id, open) => host.conversationDelivery.keptOpens.adopted(id, open, true)
    }
  }

  const readsContext = () => {
    const host = read()
    return {
      ...lifetimeContext(),
      ...collaborators(),
      seal: (id: string) => read().runtimeState.sealEventSink(id),
      retireIdleChild: host.lifetime.idleSweep.retireIdleChild,
      whenPersistedContextUsageReady: host.whenPersistedContextUsageReady,
      conversation: (sessionId: string) => read().lifetime.conversation(sessionId)
    }
  }

  const collaborators = () => {
    const host = read()
    return {
      deps: host.deps,
      tasks: host.tasks,
      lifetime: host.lifetime,
      sessions: host.sessions,
      conversationDelivery: host.conversationDelivery,
      runtimeState: host.runtimeState,
      clientDelivery: host.clientDelivery,
      subscribers: host.clientDelivery.subscribers,
      serialize: host.serialize,
      now: () => read().now()
    }
  }

  return { lifetimeContext, attachContext, readsContext, collaborators }
}
