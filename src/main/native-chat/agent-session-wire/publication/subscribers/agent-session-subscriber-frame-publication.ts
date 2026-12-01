import type {
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '../../../../../shared/agent-session/agent-session-wire'
import {
  emitSubscriberFrame,
  subscriberCommandsChanged
} from './agent-session-subscriber-frame-fields'
import {
  publishSubscriberSnapshot,
  type SubscriberDeliveryPort
} from './agent-session-subscriber-catch-up'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import type { AgentSessionProviderReceipts } from './agent-session-provider-received'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import { SubscriberFrameSuperseded } from './agent-session-subscriber-frame-capture'
import { forgetEndedTurnRows } from './agent-session-subscriber-live-text'
import type { SubscriberLanes } from './agent-session-subscriber-lane-runners'
import type { Subscriber, AgentSessionSubscribersHooks } from './agent-session-subscribe-input'

export function createSubscriberFramePublication({
  sessions,
  receipts,
  lanes,
  subscribers,
  now,
  deliveryPort,
  enqueue,
  sendLiveTail,
  hooks: readHooks,
  isActive,
  fail
}: {
  receipts: AgentSessionProviderReceipts
  sessions: ReadonlyMap<string, ReadonlyMap<string, Subscriber>>
  lanes: SubscriberLanes
  subscribers: (id: string) => Subscriber[]
  now: () => number
  deliveryPort: (
    sessionId?: string,
    journal?: AgentSessionJournal,
    queueChanged?: boolean
  ) => SubscriberDeliveryPort
  enqueue: (subscriber: Subscriber, deliver: () => Promise<unknown>) => void
  sendLiveTail: (
    subscriber: Subscriber,
    journal: AgentSessionJournal,
    fence: number
  ) => Promise<void>
  hooks: () => AgentSessionSubscribersHooks
  isActive: (subscriber: Subscriber) => boolean
  fail: (subscriber: Subscriber, error: unknown) => void
}) {
  /** Dead transports must not obscure durable mutation outcomes or poison later publications. */
  async function emit(
    subscriber: Subscriber,
    event: AgentSessionSubscribeEvent,
    options?: Parameters<SubscriberDeliveryPort['emit']>[2],
    hooks = readHooks()
  ): Promise<void> {
    try {
      if (!isActive(subscriber)) {
        return
      }
      await emitSubscriberFrame(hooks, subscriber, event, {
        ...options,
        isActive: () => isActive(subscriber)
      })
      forgetEndedTurnRows(subscriber, event)
      if (options?.historyView !== undefined && isActive(subscriber)) {
        subscriber.historyView = options.historyView
      }
    } catch (error) {
      // Nothing was sent; the newer commit's own delivery replaces the frame.
      if (error instanceof SubscriberFrameSuperseded) {
        throw error
      }
      fail(subscriber, error)
    }
  }

  return {
    receipt(subscriber: Subscriber, restate = false): void {
      const post = subscriber.postProviderReceived
      if (!post || !isActive(subscriber)) {
        return
      }
      lanes.of(subscriber).receipt(() => {
        const { cursor, fence, sessionId } = subscriber
        const providerReceived = receipts.read(subscriber, cursor.epoch, fence, restate)
        if (providerReceived) {
          post({
            type: 'batch',
            sessionId,
            batch: emptyAgentSessionBatch(cursor),
            fence,
            providerReceived
          })
        }
      }, restate)
    },

    deliverFrames(
      sessionId: string,
      journal: AgentSessionJournal,
      activity?: AgentSessionTurnActivity | null,
      queueChanged = true
    ): void {
      const hostNow = now()
      const port = deliveryPort(sessionId, journal, queueChanged)
      let owedQueue: SubscriberDeliveryPort | undefined
      // Subscribers whose waiting catch-up still owes a queue read share one port for it.
      const queuePort = () =>
        queueChanged ? port : (owedQueue ??= deliveryPort(sessionId, journal, true))
      for (const subscriber of subscribers(sessionId)) {
        lanes.of(subscriber).catchUp({
          journal,
          port,
          queuePort,
          queueChanged,
          hostNow,
          ...(activity !== undefined ? { activity } : {})
        })
      }
    },

    snapshot(sessionId: string, journal: AgentSessionJournal, fence: number): void {
      const hostNow = now()
      const port = deliveryPort(sessionId, journal)
      for (const subscriber of subscribers(sessionId)) {
        enqueue(subscriber, async () => {
          await publishSubscriberSnapshot(port, subscriber, journal, fence, hostNow)
          await sendLiveTail(subscriber, journal, fence)
        })
      }
      readHooks().onJournalPublished?.(sessionId, journal)
    },

    republishBackgroundTasks(sessionId: string, creditedOnly = false): void {
      const owed = subscribers(sessionId).filter((s) => !creditedOnly || s.detailCredit)
      for (const subscriber of owed) {
        lanes.of(subscriber).backgroundTasks()
      }
    },

    republishCommands(retired?: (sessionId: string) => boolean): void {
      const hostNow = now()
      for (const sessionId of sessions.keys()) {
        for (const subscriber of subscribers(sessionId)) {
          const invalidated = subscriber.commandsOnRequest && retired?.(sessionId)
          if (invalidated || subscriberCommandsChanged(readHooks(), subscriber)) {
            enqueue(subscriber, () =>
              emit(subscriber, {
                type: 'batch',
                sessionId,
                batch: emptyAgentSessionBatch(subscriber.cursor),
                fence: subscriber.fence,
                hostNow,
                ...(invalidated ? { commandsChanged: true as const } : {})
              })
            )
          }
        }
      }
    },
    emit
  }
}
