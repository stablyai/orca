import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { createSubscriberFramePublication } from './agent-session-subscriber-frame-publication'
import { subscriberDeliveryPort } from './agent-session-subscriber-delivery-port'
import type { QueuePublication } from '../../delivery/structured-agent-session-queued-publication'
import { ForkMarkerSubscriptions } from './agent-session-fork-marker-delivery'
import type {
  AgentSessionSubscribeInput,
  Subscriber,
  AgentSessionSubscribersHooks
} from './agent-session-subscribe-input'

import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import {
  publishSubscriberSnapshot,
  type SubscriberDeliveryPort
} from './agent-session-subscriber-catch-up'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/store/journal-sql-store'
import * as liveText from './agent-session-subscriber-live-text'
import { rememberLatestPerSession } from './structured-agent-session-activity-retention'
import { followSubscriberFrame } from './agent-session-subscriber-frame-capture'
import { resumeSubscriber } from './agent-session-stop-note-refresh'
import type { SubscriberDeliveryRetention } from './agent-session-subscriber-delivery-lane'
import { SubscriberLanes } from './agent-session-subscriber-lane-runners'
import { trackSubscriberRetention } from './agent-session-subscriber-retention'
import { AgentSessionPromptSuggestionDelivery } from './agent-session-prompt-suggestion-delivery'
import { AgentSessionContextUsageDelivery } from './agent-session-context-usage-delivery'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'

// Advance subscriber cursors independently, sending resets or reducer-projected batches as needed.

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
  private readonly retryObservers = new Map<string, Set<() => void>>()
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
      const opened = input.cursor
        ? resumeSubscriber(port, subscriber, journal, hostNow, () =>
            this.forkMarkers.refresh(subscriber, journal, true)
          )
        : publishSubscriberSnapshot(port, subscriber, journal, input.fence, hostNow).then(() => {
            subscriber.forkMarkerView = JSON.stringify(subscriber.readForkMarker?.())
          })
      await followSubscriberFrame(opened, () => this.sendLiveTail(subscriber, journal, input.fence))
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

  /** Calls `onRetry` on each live retry the session's turn publishes, which the journal never keeps. */
  observeRetries = (sessionId: string, onRetry: () => void): (() => void) => {
    const observers = this.retryObservers.get(sessionId) ?? new Set()
    this.retryObservers.set(sessionId, observers)
    const registration = () => onRetry()
    observers.add(registration)
    return () => {
      observers.delete(registration)
      if (observers.size === 0 && this.retryObservers.get(sessionId) === observers) {
        this.retryObservers.delete(sessionId)
      }
    }
  }

  activity = (sessionId: string): AgentSessionTurnActivity | null =>
    this.activityBySession.get(sessionId) ?? null

  compacting = (sessionId: string): boolean =>
    this.activity(sessionId)?.text === NATIVE_CHAT_COMPACTING_ACTIVITY

  /** Live activity ends with the agent's process, which sends no clear when it dies. */
  forgetActivity = (sessionId: string): boolean => this.activityBySession.delete(sessionId)

  retrying(sessionId: string, turnId?: string) {
    const activity = this.activityBySession.get(sessionId)
    return activity?.turnId === turnId ? activity?.retry?.kind : undefined
  }

  publish(
    sessionId: string,
    journal: AgentSessionJournal,
    activity?: AgentSessionTurnActivity | null,
    renewActivity: boolean | 'queue-only' = true
  ): void {
    if (renewActivity === 'queue-only') {
      this.hooks.onQueueWake?.(sessionId)
      return
    }
    const wasCompacting = this.compacting(sessionId)
    const last = this.activityBySession.get(sessionId)
    rememberLatestPerSession(this.activityBySession, sessionId, activity)
    if (activity?.retry) {
      this.retryObservers.get(sessionId)?.forEach((onRetry) => onRetry())
    }
    this.deliverFrames(sessionId, journal, activity)
    if (activity === undefined) {
      this.hooks.onJournalPublished?.(sessionId, journal, renewActivity)
    } else if (
      this.compacting(sessionId) !== wasCompacting ||
      activity?.retry?.kind !== last?.retry?.kind ||
      (activity?.retry && activity.turnId !== last?.turnId)
    ) {
      // The shared status says it too.
      this.hooks.onJournalPublished?.(sessionId, journal, false)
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

  rebaseFence(sessionId: string, journal: AgentSessionJournal, fence: number): void {
    this.contextUsage.publish(sessionId, null)
    this.frames.rebaseFence(sessionId, journal, fence)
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
        activity: this.activity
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
