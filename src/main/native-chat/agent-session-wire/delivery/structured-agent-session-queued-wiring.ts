import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { StructuredAgentSessionQueuedMessageDrain } from './structured-agent-session-queued-messages'
import { sessionOwesWorkForProviderSwitch } from '../operations/structured-agent-session-provider-switch-commit'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  deleteQueuedStructuredAgentMessage,
  resumeStructuredAgentQueue,
  sendQueuedStructuredAgentMessage
} from './structured-agent-session-queued-mutations'
import { sendAllQueuedStructuredAgentMessages } from './structured-agent-session-queue-batch'
import { deferredStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import {
  holdQueuedStructuredAgentMessageEdit,
  republish,
  updateQueuedStructuredAgentMessage
} from './structured-agent-session-queued-edit'
import { moveQueuedStructuredAgentMessage } from './structured-agent-session-queued-move'
import {
  providerRelayMayKeepChat,
  providerRelayRunLiveness
} from '../../../provider-relay/app-provider-relays'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

export type QueuedTargetRecord = Pick<
  AgentSessionRecord,
  'provider' | 'providerSwitchedAtFence' | 'stagedTargetSelection'
>
export type QueuedTargetPolicy = {
  resolve: (record: QueuedTargetRecord) => StructuredAgentSessionTargetSelection | null
  mark?: (agent: string) => void
}

/** Read host context lazily during field initialization; session touch renews idle activity. */
export function wireStructuredAgentSessionQueuedMessages(
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    touch: (sessionId: string) => void
  },
  context: () => StructuredAgentSessionMutationContext
) {
  const queuedTargets = new Map<string, { sessionId: string; policy: QueuedTargetPolicy }>()
  const keptAgentPending = async (sessionId: string) => {
    const record = context().deps.store.getRecord(sessionId)
    const local = record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID
    return (
      !!record &&
      providerRelayMayKeepChat(record.provider, local) &&
      (await providerRelayRunLiveness(record)) !== 'gone'
    )
  }
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    sessions,
    assertQueuedMessageAllowed: (sessionId, messageId) =>
      context().deps.assertQueuedMessageAllowed?.(sessionId, messageId),
    getRecord: (sessionId) => context().deps.store.getRecord(sessionId),
    serialize: (sessionId, task) => context().serialize(sessionId, task),
    conversationFence: (sessionId) =>
      structuredAgentSessionConversationFence(context().deps.store, sessionId),
    wakeDelivery: (sessionId) => context().wakeDelivery(sessionId),
    keptAgentPending,
    // Claiming a pick while the chat owes work would stage a switch that blocks that very work.
    owedWork: async (sessionId) => {
      const session = sessions.get(sessionId)
      return !!session && (await sessionOwesWorkForProviderSwitch(context(), sessionId, session))
    },
    captureSelection: async (sessionId, journal) => {
      const ctx = context()
      const stopping = await ctx.readStopping(sessionId)
      const child = sessions.get(sessionId)?.child
      const record = ctx.deps.store.getRecord(sessionId)
      const released =
        ctx.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      let queuedTargetOverrides:
        | Record<string, StructuredAgentSessionTargetSelection | null>
        | undefined
      if (released && record && queuedTargets.size > 0) {
        for (const [messageId, entry] of queuedTargets) {
          if (entry.sessionId === sessionId) {
            ;(queuedTargetOverrides ??= {})[messageId] = entry.policy.resolve(record)
          }
        }
      }
      return {
        authority: captureHostStructuredAgentSessionWork(
          { store: ctx.deps.store, sessions },
          sessionId,
          journal
        ),
        child: child
          ? {
              fence: child.fence,
              acquisitionGeneration: child.generation,
              ready: child.phase === 'ready',
              closing: !!child.close,
              stopping
            }
          : null,
        steering:
          record?.provider !== 'codex'
            ? { kind: 'other' }
            : child
              ? (ctx.deps.adapter.captureMessageSteeringInputs?.({
                  sessionId,
                  fence: child.fence,
                  acquisitionGeneration: child.generation
                }) ?? { kind: 'codex-unavailable' })
              : { kind: 'codex-unavailable' },
        // A provider that takes input mid-turn only by cancelling its prompt gets mail after the turn.
        mailJoinsTurn:
          !record ||
          (ctx.deps.adapter.steeringMode?.(sessionId) ??
            ctx.deps.agents.capabilities(record.provider)?.steering) !== 'queue',
        ...(ctx.deps.adapter.takesSendNow?.(sessionId) ? { takesSendNow: true as const } : {}),
        ...(record ? { provider: record.provider } : {}),
        ...(record?.providerSwitchedAtFence !== undefined
          ? { providerSwitchedAtFence: record.providerSwitchedAtFence }
          : {}),
        ...(released ? { cardPicksApply: true as const } : {}),
        ...(released && record ? { picks: { owner: record.provider } } : {}),
        ...(queuedTargetOverrides ? { queuedTargetOverrides } : {})
      }
    },
    submissionReceipt: (sessionId) => context().deps.store.submissionReceipt(sessionId),
    queuedAgentMessageOwed: (sessionId, from) =>
      context().deps.queuedAgentMessageOwed?.(sessionId, from) ?? 'owed',
    onMessageAdmitted: (message) => context().deps.onMessageAdmitted?.(message),
    onCardClaimed: (messageId, targetAgent) => {
      const entry = queuedTargets.get(messageId)
      queuedTargets.delete(messageId)
      if (entry && targetAgent) {
        entry.policy.mark?.(targetAgent)
      }
    },
    onDispose: () => queuedTargets.clear(),
    isProviderSwitchReleased: () =>
      context().deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased(),
    logger: deferredStructuredAgentSessionLogger(() => context().deps.logger)
  })
  /** Sessions with a republish waiting in their lane: more wakes before it runs add nothing. */
  const republishing = new Set<string>()
  /** Publish the queue again and look for work: what it can hand over may have changed with no write. */
  const refresh = Object.assign(
    (sessionId: string) => {
      if (sessions.get(sessionId)?.journal && !republishing.has(sessionId)) {
        republishing.add(sessionId)
        void context()
          .serialize(sessionId, async () => {
            // Off before publishing: a wake during it queues one more, so none is lost.
            republishing.delete(sessionId)
            const journal = sessions.get(sessionId)?.journal
            if (journal) {
              republish(context(), sessionId, journal)
            }
          })
          .catch(() => republishing.delete(sessionId))
      }
      drain.schedule(sessionId)
    },
    {
      /** Refresh, wait for the scheduled drain to claim any ready card, and stay in flight through delivery. */
      andDeliver: async (sessionId: string): Promise<void> => {
        refresh(sessionId)
        await context().serialize(sessionId, async () => {})
        await context().awaitDelivery?.(sessionId)
      }
    }
  )
  return {
    drain,
    refresh,
    watchQueuedTarget: (sessionId: string, messageId: string, policy: QueuedTargetPolicy) => {
      queuedTargets.set(messageId, { sessionId, policy })
    },
    onOpened: (sessionId: string) => {
      const journal = sessions.get(sessionId)?.journal
      if (journal) {
        // Installed before anything reads the next card, so every reader applies the one mail rule.
        journal.queuedMessages.mailOwed = (source) =>
          context().deps.queuedAgentMessageOwed?.(sessionId, source) ?? 'owed'
      }
      journal?.queuedMessages.editLeases.onDeadline(() => {
        void context()
          .serialize(sessionId, async () => {
            if (sessions.get(sessionId)?.journal === journal) {
              await journal.queuedMessages.editLeases.expire()
              republish(context(), sessionId, journal)
            }
          })
          .catch((error: unknown) =>
            context().deps.logger.warn('expiring a queued edit hold failed', {
              scope: 'queued-edit-hold',
              sessionId,
              error
            })
          )
      })
      drain.schedule(sessionId)
    },
    queuedMessageUpdate: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof updateQueuedStructuredAgentMessage>[2]
    ) => updateQueuedStructuredAgentMessage(context(), caller, params),
    queuedMessageEditHold: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof holdQueuedStructuredAgentMessageEdit>[2]
    ) => holdQueuedStructuredAgentMessageEdit(context(), caller, params),
    /** Generation ends wake drain without renewing idle activity. */
    onJournalActivity: (sessionId: string, activity = true, inputChanged = true) => {
      if (activity) {
        sessions.touch(sessionId)
      }
      if (inputChanged) {
        drain.schedule(sessionId)
      }
    },
    queuedMessageSend: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof sendQueuedStructuredAgentMessage>[2]
    ) => sendQueuedStructuredAgentMessage(context(), caller, params),
    queuedMessagesSendAll: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof sendAllQueuedStructuredAgentMessages>[2]
    ) => sendAllQueuedStructuredAgentMessages(context(), caller, params, keptAgentPending),
    queuedMessageDelete: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof deleteQueuedStructuredAgentMessage>[2]
    ) => {
      queuedTargets.delete(params.messageId)
      return deleteQueuedStructuredAgentMessage(context(), caller, params)
    },
    queuedMessageMove: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof moveQueuedStructuredAgentMessage>[2]
    ) => moveQueuedStructuredAgentMessage(context(), caller, params),
    queuedMessagesResume: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof resumeStructuredAgentQueue>[2]
    ) => resumeStructuredAgentQueue(context(), caller, params)
  }
}
