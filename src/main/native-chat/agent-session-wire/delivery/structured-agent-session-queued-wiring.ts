import { isExternalStagedTarget } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { StructuredAgentSessionQueuedMessageDrain } from './structured-agent-session-queued-messages'
import {
  sessionHasOpenDispatch,
  sessionOwesWorkForProviderSwitch
} from '../operations/structured-agent-session-provider-switch-commit'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  deleteQueuedStructuredAgentMessage,
  sendQueuedStructuredAgentMessage
} from './structured-agent-session-queued-mutations'
import { resumeStructuredAgentQueue } from './structured-agent-session-queued-resume'
import {
  captureQueuedLiveSelection,
  sendAllQueuedStructuredAgentMessages
} from './structured-agent-session-queue-batch'
import {
  heldMailDistro,
  holdMailForStoppedDistro
} from '../../../runtime/orchestration/mailbox/delivery-hold/stopped-distro-mail-hold'
import { isOrchestrationMessage } from '#shared/agent-session/journal/agent-session-message-source'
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

/** Read host context lazily during field initialization; session touch renews idle activity. */
export function wireStructuredAgentSessionQueuedMessages(
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    touch: (sessionId: string) => void
  },
  context: () => StructuredAgentSessionMutationContext
) {
  const keptAgentPending = async (sessionId: string) => {
    const record = context().deps.store.getRecord(sessionId)
    const local = record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID
    return (
      !!record &&
      providerRelayMayKeepChat(record.provider, local) &&
      (await providerRelayRunLiveness(record)) !== 'gone'
    )
  }
  let restartContinued = false
  /** 'released': clients may have read the card as next since, so a new hold is published again. */
  const mailHolds = new WeakMap<object, 'held' | 'released'>()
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
    restartContinued: () => restartContinued,
    // Claiming a switch while the chat owes work would stage a switch that blocks that very work.
    // Open worker tasks still hold implicit switches while explicit picks lift the open-task gate.
    owedWork: async (sessionId) => {
      const session = sessions.get(sessionId)
      if (!session) {
        return { owes: false, owesImplicit: false }
      }
      const ctx = context()
      const owes = await sessionOwesWorkForProviderSwitch(ctx, sessionId, session, {
        allowOpenWorkerTask: true
      })
      return {
        owes,
        owesImplicit: owes || sessionHasOpenDispatch(ctx, sessionId)
      }
    },
    captureSelection: async (sessionId, journal) => {
      const ctx = context()
      const stopping = await ctx.readStopping(sessionId)
      const record = ctx.deps.store.getRecord(sessionId)
      const released =
        ctx.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      const live = captureQueuedLiveSelection(ctx, sessionId, journal, stopping, record)
      // Handing a card over after an approval mode pick would cancel the running turn.
      const approvalModeDiffers =
        live.steering.kind === 'codex' && live.steering.approvalModeDiffers
      const queueBoundary = approvalModeDiffers
        ? undefined
        : ctx.deps.adapter.queueBoundaryState?.(sessionId)
      const saved =
        record &&
        (isBotGroupMemberSession(sessionId) ||
          record.stagedTargetSelection === undefined ||
          isExternalStagedTarget(record.stagedTargetSelection))
          ? ctx.deps.resolveDefaultTargetSelection?.(record)?.agent
          : undefined
      return {
        ...live,
        // A provider that takes input mid-turn only by cancelling its prompt gets mail after the turn.
        // One writing its answer gets it at the turn's next step, unless it is urgent.
        mailJoinsTurn:
          !record ||
          (!approvalModeDiffers &&
            (ctx.deps.adapter.steeringMode?.(sessionId) ??
              ctx.deps.agents.capabilities(record.provider)?.steering) !== 'queue' &&
            (live.steering.kind === 'codex' && live.steering.writingAnswer ? 'urgent' : true)),
        ...(ctx.deps.adapter.takesSendNow?.(sessionId) ? { takesSendNow: true as const } : {}),
        ...(queueBoundary ? { queueBoundary } : {}),
        ...(released ? { cardPicksApply: true as const } : {}),
        ...(released && record ? { picks: { owner: record.provider, saved } } : {})
      }
    },
    submissionReceipt: (sessionId) => context().deps.store.submissionReceipt(sessionId),
    queuedAgentMessageOwed: (sessionId, from) =>
      context().deps.queuedAgentMessageOwed?.(sessionId, from) ?? 'owed',
    agentMailWaits: async (sessionId, run) => {
      const waits = await holdMailForStoppedDistro(context().deps, sessionId, {
        name: 'queue',
        run: () => {
          const released = sessions.get(sessionId)?.journal
          if (released) {
            mailHolds.set(released, 'released')
          }
          run()
        }
      })
      const journal = sessions.get(sessionId)?.journal
      if (journal && (waits ? mailHolds.get(journal) !== 'held' : mailHolds.delete(journal))) {
        if (waits) {
          mailHolds.set(journal, 'held')
        }
        // Else clients still name the card as next and show the chat as working.
        context().publish(sessionId, journal)
      }
      return waits
    },
    onMessageAdmitted: (message) => context().deps.onMessageAdmitted?.(message),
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
  // Deferred past the host's own field setup. A chat opened later looks for itself.
  void Promise.resolve().then(async () => {
    const settled = context().deps.restartContinued?.()
    if (settled) {
      await settled
      restartContinued = true
      ;[...sessions.keys()].filter(isBotGroupMemberSession).forEach(refresh)
    }
  })
  return {
    drain,
    refresh,
    /** An open task holds an implicit queued or parked switch; its end writes nothing here, so wake both. */
    onWorkerTaskChanged: (sessionId: string) => {
      const journal = sessions.get(sessionId)?.journal
      if (!journal) {
        return
      }
      const { store, hasOpenDispatch } = context().deps
      const record = store.getRecord(sessionId)
      if (!record || hasOpenDispatch?.(record) === true) {
        return
      }
      if (journal.queuedMessages.waitingCount() !== 0) {
        refresh(sessionId)
      }
      context().wakeDelivery(sessionId)
    },
    onOpened: (sessionId: string) => {
      const journal = sessions.get(sessionId)?.journal
      if (journal) {
        // Installed before anything reads the next card, so every reader applies the one custody rule.
        journal.queuedMessages.messageOwed = (source) => {
          const owed = context().deps.queuedAgentMessageOwed?.(sessionId, source) ?? 'owed'
          return owed === 'owed' && isOrchestrationMessage(source) && heldMailDistro(sessionId)
            ? 'unavailable'
            : owed
        }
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
    ) => deleteQueuedStructuredAgentMessage(context(), caller, params),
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
