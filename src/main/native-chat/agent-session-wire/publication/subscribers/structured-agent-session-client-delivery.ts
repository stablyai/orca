import type { ChildWorkFilter } from '../../observations/structured-agent-session-open-child-work'
import type { LiveTextReaders } from '../../journal-ingress/structured-agent-session-event-sink'
import type { UsageLimitDeliveryHooks } from '../../recovery/structured-agent-session-host-background'
import { readForkMarker } from '../history/agent-session-fork-marker'
import { StructuredAgentSessionJournalObservers } from '../../observations/structured-agent-session-journal-observers'
import type { StructuredAgentSessionConversations } from '../../host/structured-agent-session-conversations'
import { StructuredAgentSessionSavedStatus } from '../../observations/structured-agent-session-saved-status'
import { createStructuredAgentSessionHostRequestFailures } from '../../observations/structured-agent-session-host-request-failures'
import { createStructuredAgentSessionCommandReads } from '../../options/structured-agent-session-command-reads'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { AgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentChildWorkView } from '#shared/agent-status/child-work/agent-status-child-work-view'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/store/journal-sql-store'
import { structuredSessionBackgroundTasksView } from '#shared/agent-session/view/structured-session-background-tasks-view'
import type { SubscriberFieldHooks } from './agent-session-subscriber-frame-fields'
import { AgentSessionSubscribers } from './structured-agent-session-subscribers'
import { notifyPromptSuggestionInterest as onSuggestionInterest } from '../../../prompt-suggestions/structured-prompt-suggestion-wiring'
import {
  structuredQueueSendGate,
  tryReadQueuePublication
} from '../../delivery/structured-agent-session-queued-publication'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../../host/structured-agent-session-host-types'
import { AGENT_SESSION_NOT_ATTACHED } from '../../operations/structured-agent-session-mutation-refusals'
import {
  StructuredAgentSessionSendSettlement,
  sendSettlementReading
} from '../../delivery/structured-agent-session-send-settlement'
import { readHostStructuredAgentSessionWork } from '../../observations/structured-agent-session-read-work'
import { structuredAgentSessionConversationFence } from '../../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionStatusFeed } from '../../observations/structured-agent-session-status-feed'
import type { StructuredAgentSessionStatusSubscriber as StatusSubscriber } from '../../observations/structured-agent-session-status-feed-deps'
import type { CapturedChildWorkStops } from '../../observations/structured-agent-session-status-ownership'
import * as hostStatus from '../../observations/structured-agent-session-host-status-feed'
import {
  StructuredAgentSessionTurnCompletionFeed,
  type StructuredAgentSessionTurnCompletionSubscriber as TurnCompletionSubscriber
} from '../../observations/structured-agent-session-turn-completion-feed'

export class StructuredAgentSessionClientDelivery {
  readonly subscribers: AgentSessionSubscribers
  readonly waitForSendSettlement: StructuredAgentSessionSendSettlement['wait']
  private stopAtRestCommandUpdates: () => void = () => undefined
  private readonly savedStatus
  private readonly statusFeed
  readonly backgroundWork
  readonly turnCompletionFeed
  readonly requestFailures
  private readonly sendSettlement
  private readonly commandReads = createStructuredAgentSessionCommandReads(() => this.deps())
  private readonly journalObservers = new StructuredAgentSessionJournalObservers(
    (sessionId, error) =>
      this.deps().logger.warn('observing a journal publication failed', {
        scope: 'journal-delivery',
        sessionId,
        error
      })
  )

  constructor(
    private readonly sessions: Map<string, StructuredAgentSessionHostSession>,
    now: () => number,
    private readonly deps: () => StructuredAgentSessionHostDeps,
    /** Wake queue on every publish; only journal activity renews idle time, not generation end. */
    private readonly queue: {
      onJournalActivity: (sessionId: string, activity?: boolean, inputChanged?: boolean) => void
      drain?: { checking: ReadonlySet<string> }
    },
    onAgentStarted: (sessionId: string) => void,
    private readonly onChildWorkChanged: (sessionId: string) => void,
    // Current clients interpret an absent opening roster as no tasks.
    readBackgroundTasks: NonNullable<SubscriberFieldHooks['readBackgroundTasks']>,
    starting?: (sessionId: string) => boolean,
    private readonly publications?: Pick<
      StructuredAgentSessionConversations,
      'publish' | 'endPublications'
    >,
    usageLimit?: UsageLimitDeliveryHooks,
    readLiveText?: (id: string, readers?: LiveTextReaders) => readonly AgentJournalRenderItem[]
  ) {
    this.requestFailures = createStructuredAgentSessionHostRequestFailures(sessions, deps)
    this.savedStatus = new StructuredAgentSessionSavedStatus(deps, (id) =>
      this.statusFeed.publishPlace(id)
    )
    this.statusFeed = hostStatus.createStructuredAgentSessionHostStatusFeed({
      onPublished: this.savedStatus.observe,
      sessions,
      starting,
      compacting: (id) => this.subscribers?.compacting(id) === true,
      retrying: (id, turnId) => this.subscribers?.retrying(id, turnId),
      now,
      currentWork: (sessionId, journal) => this.currentWork(sessionId, journal),
      deps,
      onAgentStarted: (id) => (this.turnCompletionFeed.reopened.askAgain(id), onAgentStarted(id)),
      onChildWorkChanged,
      readUsageLimitContinue: usageLimit?.read,
      switchHoldsEnd: usageLimit?.holdsEnd
    })
    this.backgroundWork = this.statusFeed.backgroundWork
    this.turnCompletionFeed = new StructuredAgentSessionTurnCompletionFeed({
      sessions,
      now,
      reobserve: (id) => void this.reobserveTurnEnd(id),
      readStatusState: async (id, j) => (await this.journalProjection(id, j))?.state ?? null,
      readChildWork: (id) => this.statusFeed.readChildWork(id),
      readAsyncQuestionsSkippedThrough: (id) =>
        this.deps().store.getRecord(id)?.asyncQuestionsSkippedThrough,
      switchHoldsEnd: usageLimit?.holdsEnd
    })
    this.sendSettlement = new StructuredAgentSessionSendSettlement((sessionId) =>
      this.settlementReading(sessionId, this.requireJournal(sessionId))
    )
    this.waitForSendSettlement = this.sendSettlement.wait
    this.subscribers = new AgentSessionSubscribers({
      ...(readLiveText ? { readLiveText } : {}),
      readForkJournal: (id) => this.sessions.get(id)?.journal,
      readSessionJournal: (id) => this.sessions.get(id)?.journal,
      readForkMarker: (sessionId) => readForkMarker(this.deps().store, sessionId),
      commandsPending: (id) => this.deps().adapter.commandsPending?.(id) ?? false,
      readCommands: this.commandReads.read,
      readQueuePublication: (sessionId, work, inLane) => {
        const { store, hasOpenDispatch, isProviderSwitchReleased } = this.deps()
        const isMonitoring = (id: string) =>
          structuredSessionBackgroundTasksView(readBackgroundTasks(id), null).isMonitoring
        const host = { store, sessions, hasOpenDispatch, isProviderSwitchReleased, isMonitoring }
        return tryReadQueuePublication(
          sessions.get(sessionId)?.journal,
          structuredQueueSendGate(host, sessionId, now, work),
          inLane,
          () => this.queue.drain?.checking.has(sessionId) === true
        )
      },
      readBackgroundTasks,
      onJournalPublished: (sessionId, journal, activity = true) =>
        this.publishJournal(sessionId, journal, activity),
      onQueueWake: (id) => this.queue.onJournalActivity(id, false, true),
      readCurrentWork: (sessionId, journal) => this.currentWork(sessionId, journal),
      readWorkFrame: (sessionId, journal, rows) =>
        this.statusFeed.journalProjection.workFrame(sessionId, journal, rows),
      onPromptSuggestionInterest: (id, wanted) => onSuggestionInterest(this.deps(), id, wanted)
    })
  }

  watchAtRestCommands(adapter: StructuredAgentSessionHostDeps['adapter']): void {
    this.stopAtRestCommandUpdates =
      adapter.atRestCommands?.onChange((change) =>
        this.subscribers.republishCommands(
          change
            ? (id) => {
                const r = this.deps().store.getRecord(id)
                return r != null && change.retired(r)
              }
            : undefined
        )
      ) ?? (() => undefined)
  }

  readCommandsSettled = this.commandReads.settled
  readUsageLimitCut = (id: string, sweep = false) =>
    this.statusFeed.journalProjection.usageLimitCut(id, sweep)
  reobserveTurnEnd = (id: string): void | Promise<void> =>
    this.statusFeed.publish(id, undefined, undefined, this.observeTurnCompletion)

  drainStatusWrites = (): Promise<void> => this.savedStatus.drain()
  drainChildWork = (id?: string): Promise<void> => this.statusFeed.drainChildWork(id)
  publishSavedStatusGroup: StructuredAgentSessionStatusFeed['publishSavedGroup'] = (visit) =>
    this.statusFeed.publishSavedGroup(visit)
  publishStatus = (id: string): void | Promise<void> => this.statusFeed.publish(id)
  publishConversationName = (id: string): void => this.statusFeed.publishConversationName(id)
  publishRecordNotes = (id: string): void => this.statusFeed.publishRecordNotes(id)

  private readonly observeTurnCompletion: NonNullable<
    Parameters<StructuredAgentSessionStatusFeed['publish']>[3]
  > = (p, id) => this.turnCompletionFeed.observeProjection(id, p)

  publishChildWork: hostStatus.PublishChildWorkEvidence = (id, edges, producer, answers) => {
    const wake = () => this.queue.onJournalActivity(id, false)
    const publish = answers && this.statusFeed.stageAnswers(id, answers)
    if (edges.length || !answers) {
      this.statusFeed.publishChildWork(id, edges, producer, this.observeTurnCompletion, wake)
    }
    publish?.(producer, wake)
    this.sessions.get(id)?.workChanged?.()
  }

  readStopping = async (id: string): Promise<boolean> => {
    const p = await this.journalProjection(id)
    return p?.stopping === true && p.state.summary.status === 'working'
  }

  readChildWork = (sessionId: string): AgentChildWorkView[] | undefined =>
    this.statusFeed.readChildWork(sessionId)

  lastSendAt = (id: string): number | undefined => this.statusFeed.lastSendAt(id)

  readCommandDetail = (id: string, child: string) => this.statusFeed.readCommandDetail(id, child)

  childWorkOpen = (id: string, filter?: ChildWorkFilter) =>
    this.statusFeed.childWorkOpen(id, filter) ||
    (filter !== 'non-agent' &&
      filter !== 'commands' &&
      !!this.backgroundWork.taskAnswers?.(id)?.owedTo &&
      (filter !== 'blocks-limit-switch' || this.statusFeed.childWorkOpen(id, 'commands')))

  captureChildWorkStops = (id: string, handleIds: readonly string[]): CapturedChildWorkStops =>
    this.statusFeed.captureChildWorkStops(id, handleIds)

  childWorkIncomplete = (id: string): boolean => this.statusFeed.childWorkIncomplete(id)

  publishStatusAndSettlement = (sessionId: string): void => {
    this.publications?.publish(sessionId, 'operational')
    this.statusFeed.publish(sessionId)
    const journal = this.sessions.get(sessionId)?.journal
    if (journal) {
      this.sendSettlement.publish(sessionId, this.settlementReading(sessionId, journal))
      this.queue.onJournalActivity(sessionId, false)
    }
  }

  handoverBegan = (sessionId: string, send: AgentJournalSubmission): void =>
    this.sendSettlement.handoverBegan(sessionId, send, () =>
      this.settlementReading(sessionId, this.requireJournal(sessionId))
    )

  /** Publish generation-end evidence even without cleanup rows; wake queue without renewing idle time.
   * restate rebaselines readers after fence movement. */
  publishGenerationEnded = (
    sessionId: string,
    options: { restate?: boolean; settled?: boolean } = {}
  ): void => {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return
    }
    try {
      this.requestFailures.generationEnded(sessionId, { settled: options.settled })
    } catch (error) {
      this.deps().logger.warn('observing a request death failed', {
        scope: 'request-outcomes',
        sessionId,
        error
      })
    }
    // Invalidate cached work before every reader re-derives.
    session.operationalRevision = (session.operationalRevision ?? 0) + 1
    const { journal } = session
    this.subscribers.contextUsage.clearIf(sessionId, options.settled)
    if (!session.child) {
      this.subscribers.forgetActivity(sessionId)
    }
    this.publications?.publish(sessionId, 'operational')
    if (options.restate) {
      const fence = structuredAgentSessionConversationFence(this.deps().store, sessionId)
      this.subscribers.rebaseFence(sessionId, journal, fence)
      return
    }
    this.subscribers.deliverFrames(sessionId, journal)
    this.publishJournal(sessionId, journal, false)
  }

  readCurrentWork = async (sessionId: string, options?: { signal?: AbortSignal }) => {
    const journal = this.sessions.get(sessionId)?.journal
    return journal ? this.currentWork(sessionId, journal, options?.signal) : null
  }

  publishRestored = (sessionId: string): void => {
    this.publications?.publish(sessionId, 'reset')
    this.statusFeed.publish(sessionId, undefined, { replay: true }, (projection) =>
      this.turnCompletionFeed.observeProjection(sessionId, projection, { historical: true })
    )
  }

  /** Observe every journal publication, including row-free wakes, without opening a client stream.
   *  `seed` reads the journal as it is now, so an observer comparing publications has a baseline. */
  observeJournalPublications = (
    sessionId: string,
    observer: (journal: AgentSessionJournal) => void,
    seed?: (journal: AgentSessionJournal | undefined) => void
  ): (() => void) => {
    const unsubscribe = this.journalObservers.add(sessionId, observer)
    seed?.(this.sessions.get(sessionId)?.journal)
    return unsubscribe
  }

  subscribeStatus = (subscriber: StatusSubscriber) => this.statusFeed.subscribe(subscriber)
  forgetStatus = (sessionId: string): void => this.statusFeed.forget(sessionId)
  removeStatus: StructuredAgentSessionStatusFeed['remove'] = (sessions) => (
    this.subscribers.contextUsage.clearMany(sessions),
    this.statusFeed.remove(sessions)
  )

  readStatusSummary = (id: string) => this.statusFeed.readPublished(id)
  readPublishedWork = (id: string) => this.statusFeed.readPublishedWork(id)
  subscribeTurnCompletions = (s: TurnCompletionSubscriber) => this.turnCompletionFeed.subscribe(s)

  /** Closing handles retains session-list rows; agent-status retains them only while tabs need them. */
  closeSession(sessionId: string, options: { listed: boolean }): void {
    this.subscribers.contextUsage.publish(sessionId, null)
    this.subscribers.forgetActivity(sessionId)
    this.publications?.publish(sessionId, 'detach')
    this.requestFailures.forget(sessionId)
    this.sendSettlement.closeSession(sessionId)
    this.statusFeed[options.listed ? 'revokeLive' : 'close'](sessionId)
    // Reopen rebaselines instead of reannouncing the prior turn.
    this.turnCompletionFeed.forget(sessionId)
    // Readers outlive the conversation: re-derive what they may open now, before the journal
    // closes or anything awaits.
    this.onChildWorkChanged(sessionId)
  }

  stopDelivery(): void {
    this.turnCompletionFeed.stopPromptHolds()
    this.publications?.endPublications()
  }

  async closeAll(): Promise<void> {
    this.stopDelivery()
    await Promise.all([this.drainChildWork(), this.drainStatusWrites()])
    this.stopAtRestCommandUpdates()
    this.sendSettlement.closeAll()
    for (const c of [this.requestFailures, this.turnCompletionFeed, this.journalObservers]) {
      c.clear()
    }
  }

  publishJournal(
    sessionId: string,
    journal: AgentSessionJournal,
    activity = true,
    inputChanged = true
  ): void {
    this.statusFeed.publish(sessionId, journal, undefined, this.observeTurnCompletion)
    this.sendSettlement.publish(sessionId, this.settlementReading(sessionId, journal))
    this.queue.onJournalActivity(sessionId, activity, inputChanged)
    this.journalObservers.publish(sessionId, journal)
  }

  private journalProjection(sessionId: string, journal?: AgentSessionJournal) {
    const source = journal ?? this.sessions.get(sessionId)?.journal
    return source ? this.statusFeed.journalProjection(sessionId, source) : null
  }

  // Called inside queue admission too: misses must use direct readers, never admit/readInOrder.
  private currentWork(sessionId: string, journal: AgentSessionJournal, signal?: AbortSignal) {
    return this.statusFeed.journalProjection.work(sessionId, journal, signal)
  }

  private settlementReading(sessionId: string, journal: AgentSessionJournal) {
    const host = { store: this.deps().store, sessions: this.sessions }
    return sendSettlementReading(journal, (operation) =>
      readHostStructuredAgentSessionWork(host, sessionId, operation)
    )
  }

  private requireJournal(id: string): AgentSessionJournal {
    const journal = this.sessions.get(id)?.journal
    if (!journal) {
      throw new AgentSessionRefusalError(AGENT_SESSION_NOT_ATTACHED)
    }
    return journal
  }
}
