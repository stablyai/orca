import { createSubscriberFramePublication } from './agent-session-subscriber-frame-publication'
import { subscriberDeliveryPort } from './agent-session-subscriber-delivery-port'
import type { QueuePublication } from '../../delivery/structured-agent-session-queued-publication'
import { ForkMarkerSubscriptions } from './agent-session-fork-marker-delivery'
import type {
  AgentSessionSubscribeInput,
  Subscriber,
  AgentSessionSubscribersHooks
} from './agent-session-subscribe-input'

import type { AgentSessionTurnActivity } from '../../../../../shared/agent-session/agent-session-wire'
import {
  publishSubscriberSnapshot,
  type SubscriberDeliveryPort
} from './agent-session-subscriber-catch-up'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import * as liveText from './agent-session-subscriber-live-text'
import { rememberLatestPerSession } from './structured-agent-session-activity-retention'
import { resumeSubscriber } from './agent-session-stop-note-refresh'
import type { SubscriberDeliveryRetention } from './agent-session-subscriber-delivery-lane'
import { SubscriberLanes } from './agent-session-subscriber-lane-runners'
import { trackSubscriberRetention } from './agent-session-subscriber-retention'
import { AgentSessionPromptSuggestionDelivery } from './agent-session-prompt-suggestion-delivery'
import { AgentSessionContextUsageDelivery } from './agent-session-context-usage-delivery'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import type { StructuredAgentSessionEphemeralTarget } from '../../journal-ingress/structured-agent-session-ephemeral-publications'

// Advance subscriber cursors independently, sending resets or reducer-projected batches as needed.

export type { AgentSessionSubscribersHooks } from './agent-session-subscribe-input'

export class AgentSessionSubscribers {
  private readonly lanes = new SubscriberLanes({
    deliveryPort: () => this.deliveryPort(),
    emitContextUsage: (subscriber, { contextUsage, hostNow }) =>
      this.frames.emit(
        subscriber,
        {
          type: 'batch',
          sessionId: subscriber.sessionId,
          batch: emptyAgentSessionBatch(subscriber.cursor),
          fence: subscriber.fence,
          hostNow,
          contextUsage
        },
        { withholdQueued: true }
      ),
    now: () => this.now(),
    isActive: (subscriber) => this.isActive(subscriber),
    fail: (subscriber, error) => this.fail(subscriber, error)
  })
  private readonly bySession = new Map<string, Map<string, Subscriber>>()
  private readonly forkMarkers = new ForkMarkerSubscriptions(
    () => this.deliveryPort(),
    (id) => this.subscribers(id),
    () => this.now(),
    (id) => this.hooks.readForkJournal?.(id),
    (subscriber, journal) =>
      this.enqueue(subscriber, () => this.forkMarkers.refresh(subscriber, journal))
  )
  private readonly activityBySession = new Map<string, AgentSessionTurnActivity>()
  private readonly viewerShows = new liveText.LiveTextViewerShows({
    isActive: (subscriber) => this.isActive(subscriber),
    enqueue: (subscriber, deliver) => this.enqueue(subscriber, deliver),
    journal: (sessionId) => this.hooks.readSessionJournal?.(sessionId),
    sendTail: (subscriber, journal) => this.sendLiveTail(subscriber, journal, subscriber.fence),
    session: (sessionId) => this.bySession.get(sessionId)
  })
  readonly promptSuggestions = new AgentSessionPromptSuggestionDelivery({
    subscribers: (sessionId) => this.subscribers(sessionId),
    send: (subscriber, event) =>
      this.enqueue(subscriber, () => this.frames.emit(subscriber, event())),
    now: () => this.now(),
    onInterestChanged: (id, wanted) => this.hooks.onPromptSuggestionInterest?.(id, wanted)
  })
  readonly contextUsage = new AgentSessionContextUsageDelivery({
    subscribers: (sessionId) => this.subscribers(sessionId),
    send: (subscriber, contextUsage, hostNow) =>
      this.lanes.of(subscriber).contextUsage({ contextUsage, hostNow }),
    now: () => this.now()
  })

  private readonly frames = createSubscriberFramePublication({
    sessions: this.bySession,
    lanes: this.lanes,
    subscribers: (id) => this.subscribers(id),
    now: () => this.now(),
    deliveryPort: (...args) => this.deliveryPort(...args),
    enqueue: (subscriber, deliver) => this.enqueue(subscriber, deliver),
    sendLiveTail: (subscriber, journal, fence) => this.sendLiveTail(subscriber, journal, fence),
    hooks: () => this.hooks,
    isActive: (subscriber) => this.isActive(subscriber),
    fail: (subscriber, error) => this.fail(subscriber, error)
  })

  // The channel that owns the roster sets `readBackgroundTaskLane` after construction.
  constructor(readonly hooks: AgentSessionSubscribersHooks = {}) {
    trackSubscriberRetention(this)
  }

  /** What waits behind each subscriber's active delivery, for memory diagnostics. */
  retention(counted: Set<object>): SubscriberDeliveryRetention[] {
    return this.lanes.retention(this.bySession, this.now(), counted)
  }

  subscriberCount(sessionId: string): number {
    return this.bySession.get(sessionId)?.size ?? 0
  }

  open(
    input: AgentSessionSubscribeInput & { journal: AgentSessionJournal; fence: number }
  ): () => void {
    const { journal, ...fields } = input
    const liveCursor = journal.cursor()
    const subscriber: Subscriber = {
      ...fields,
      readForkMarker: () => this.hooks.readForkMarker?.(fields.sessionId),
      cursor: input.cursor ?? { epoch: liveCursor.epoch, sequence: 0 },
      boundedFrames: input.boundedFrames === true,
      readsCurrentRequests: input.readsCurrentRequests === true,
      snapshotCatchUp: input.snapshotCatchUp !== false
    }
    const session = this.bySession.get(input.sessionId) ?? new Map<string, Subscriber>()
    subscriber.stopped = this.lanes.of(subscriber).stopped
    const replaced = session.get(input.id)
    if (replaced) {
      this.lanes.clear(replaced)
    }
    session.set(input.id, subscriber)
    this.bySession.set(input.sessionId, session)
    liveText.noteLiveTextReadersChanged(session)
    this.viewerShows.watch(subscriber, input.onLiveTextShown)

    this.forkMarkers.add(subscriber)
    this.enqueue(subscriber, async () => {
      const hostNow = this.now()
      const port = this.deliveryPort(input.sessionId, journal)
      if (input.cursor) {
        await resumeSubscriber(port, subscriber, journal, hostNow, () =>
          this.forkMarkers.refresh(subscriber, journal, true)
        )
      } else {
        await publishSubscriberSnapshot(port, subscriber, journal, input.fence, hostNow)
        subscriber.forkMarkerView = JSON.stringify(subscriber.readForkMarker?.())
      }
      await this.sendLiveTail(subscriber, journal, input.fence)
    })
    this.promptSuggestions.opened(subscriber)
    this.contextUsage.opened(subscriber)
    const { sessionId, id } = subscriber
    return () => this.close(sessionId, id)
  }

  close(sessionId: string, id: string): void {
    const session = this.bySession.get(sessionId)
    const subscriber = session?.get(id)
    if (!session || !subscriber) {
      return
    }
    this.drop(subscriber)
    try {
      subscriber.emit({ type: 'end' })
    } catch {
      // The transport is already gone; teardown must remain idempotent.
    }
  }

  publish(
    sessionId: string,
    journal: AgentSessionJournal,
    activity?: AgentSessionTurnActivity | null
  ): void {
    rememberLatestPerSession(this.activityBySession, sessionId, activity)
    this.deliverFrames(sessionId, journal, activity)
    if (activity === undefined) {
      this.hooks.onJournalPublished?.(sessionId, journal)
    }
  }

  publishLiveText = (
    sessionId: string,
    journal: AgentSessionJournal,
    fence: number,
    read: liveText.SubscriberLiveTextSource
  ): void => {
    // Shown viewers also take a reply's newest text; the rest get main's live text, read apart.
    // Groups are kept until a subscriber joins, leaves, or is shown or hidden; one read each.
    for (const group of liveText.sessionLiveTextFanOut(this.bySession.get(sessionId)).groups) {
      const active = group.members.some(this.isActive)
      const items = !active ? [] : typeof read === 'function' ? read(group.readers) : read
      const live = { journal, fence, items, hostNow: this.now() }
      // Checked per subscriber, in case ending one ends another mid fan-out.
      const recipients = [...liveText.liveTextRecipients(group, items.length > 0)]
      recipients.forEach((t) => this.isActive(t) && this.lanes.of(t).liveText(live))
    }
  }

  /** The bound event sink's ephemeral publishers for one session. */
  ephemeralTarget = (sessionId: string): StructuredAgentSessionEphemeralTarget => ({
    publishPromptSuggestion: (suggestion) => this.promptSuggestions.publish(sessionId, suggestion),
    publishContextUsage: (usage) => this.contextUsage.publish(sessionId, usage),
    publishProviderReceived: (clientMessageId) => this.providerReceived(sessionId, clientMessageId),
    hasProviderReceiptReader: () =>
      this.subscribers(sessionId).some(
        (subscriber) => subscriber.receivesProviderReceipts === true && this.isActive(subscriber)
      )
  })

  /** In-memory only: a reader that misses it keeps "Sending…" until the echo. Sent bare and at
   *  once, outside the delivery lane, so it reads no queue, restates no state and splits no
   *  catch-up; the reader drops the frame after noting it. */
  private providerReceived(sessionId: string, clientMessageId: string): void {
    for (const subscriber of this.subscribers(sessionId)) {
      if (!subscriber.receivesProviderReceipts || !this.isActive(subscriber)) {
        continue
      }
      try {
        subscriber.emit({
          type: 'batch',
          sessionId,
          batch: emptyAgentSessionBatch(subscriber.cursor),
          providerReceived: clientMessageId
        })
      } catch (error) {
        this.fail(subscriber, error)
      }
    }
  }

  /** What a request's frame captures with, outside any subscriber. */
  frameHooks = (sessionId: string, journal: AgentSessionJournal) =>
    this.deliveryPort(sessionId, journal).hooks

  async readQueuePublication(sessionId: string): Promise<QueuePublication | undefined> {
    return (await this.hooks.readQueuePublication?.(sessionId)) ?? undefined
  }

  deliverFrames(
    sessionId: string,
    journal: AgentSessionJournal,
    activity?: AgentSessionTurnActivity | null,
    queueChanged = true
  ): void {
    this.frames.deliverFrames(sessionId, journal, activity, queueChanged)
  }

  snapshot(sessionId: string, journal: AgentSessionJournal, fence: number): void {
    this.contextUsage.publish(sessionId, null)
    this.frames.snapshot(sessionId, journal, fence)
  }

  /** `creditedOnly`: only readers holding detail credit are owed (an authority-only wake, or the
   *  conversation is gone). */
  republishBackgroundTasks(sessionId: string, creditedOnly = false): void {
    this.frames.republishBackgroundTasks(sessionId, creditedOnly)
  }

  republishCommands(retired?: (sessionId: string) => boolean): void {
    this.frames.republishCommands(retired)
  }

  refreshForkSources(
    readJournal: (sessionId: string) => AgentSessionJournal | undefined,
    sourceIds?: readonly string[]
  ): void {
    this.forkMarkers.refreshSources(readJournal, sourceIds)
  }

  liveTextReaders = (sessionId: string) =>
    liveText.sessionLiveTextReaders(this.bySession.get(sessionId))
  /** A subscriber's newest live text as it opens, takes a snapshot, or says it is shown, counted
   *  against its cap. One behind a save gets none, leaving it for after its catch-up. */
  private sendLiveTail(subscriber: Subscriber, journal: AgentSessionJournal, fence: number) {
    const { sessionId } = subscriber
    const readers = liveText.subscriberLiveTextReaders(subscriber)
    const taken = this.hooks.readLiveText?.(sessionId, readers)
    const sends = !!taken?.length && liveText.subscriberAtHead(subscriber, journal)
    const items = sends && this.lanes.of(subscriber).sendsLiveText(taken) ? taken : []
    const [subscribers, hostNow] = [[subscriber], this.now()]
    const tail = { sessionId, journal, fence, items, subscribers, hostNow }
    return liveText.publishSubscriberLiveText(this.deliveryPort(), tail)
  }

  private subscribers = (sessionId: string): Subscriber[] => [
    ...(this.bySession.get(sessionId)?.values() ?? [])
  ]

  private now = (): number => this.hooks.now?.() ?? Date.now()

  private deliveryPort(
    sessionId?: string,
    journal?: AgentSessionJournal,
    queueChanged = true
  ): SubscriberDeliveryPort {
    return subscriberDeliveryPort(
      {
        hooks: this.hooks,
        emit: (target, event, options, hooks) => this.frames.emit(target, event, options, hooks),
        isActive: this.isActive,
        activity: (id) => this.activityBySession.get(id) ?? null
      },
      sessionId,
      journal,
      queueChanged
    )
  }

  private isActive = (subscriber: Subscriber): boolean =>
    this.bySession.get(subscriber.sessionId)?.get(subscriber.id) === subscriber

  private enqueue(subscriber: Subscriber, deliver: () => Promise<unknown>): void {
    this.lanes.of(subscriber).ordered(deliver)
  }

  /**
   * A dropped subscriber gets no more frames, so end its stream or the client never resubscribes.
   * An inactive subscriber was already ended, and a newer one may now own its id.
   */
  private fail(subscriber: Subscriber, error: unknown): void {
    if (!this.isActive(subscriber)) {
      return
    }
    this.drop(subscriber)
    subscriber.end?.(error)
  }

  private drop(subscriber: Subscriber): void {
    this.lanes.clear(subscriber)
    const session = this.bySession.get(subscriber.sessionId)
    session?.delete(subscriber.id)
    liveText.noteLiveTextReadersChanged(session)
    if (session?.size === 0) {
      this.bySession.delete(subscriber.sessionId)
      this.forkMarkers.delete(subscriber)
    }
    this.promptSuggestions.reconcile(subscriber.sessionId)
  }
}
