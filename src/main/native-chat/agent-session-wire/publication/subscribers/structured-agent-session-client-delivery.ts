import type { LiveTextReaders } from '../../journal-ingress/structured-agent-session-event-sink'
import type { UsageLimitDeliveryHooks } from '../../recovery/structured-agent-session-usage-limit-switch-hold'
import { readForkMarker } from '../history/agent-session-fork-marker'
import { StructuredAgentSessionJournalObservers } from '../../observations/structured-agent-session-journal-observers'
import type { StructuredAgentSessionConversations } from '../../host/structured-agent-session-conversations'
import { StructuredAgentSessionSavedStatus } from '../../observations/structured-agent-session-saved-status'
import { createStructuredAgentSessionHostRequestFailures as createRequestFailures } from '../../observations/structured-agent-session-host-request-failures'
import { createStructuredAgentSessionCommandReads } from '../../options/structured-agent-session-command-reads'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AgentSessionRefusalError } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import type { SubscriberFieldHooks } from './agent-session-subscriber-frame-fields'
import { AgentSessionSubscribers } from './structured-agent-session-subscribers'
import {
  structuredQueueSendGate,
  tryReadQueuePublication
} from '../../delivery/structured-agent-session-queued-publication'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../../host/structured-agent-session-host-types'
import '../../operations/structured-agent-session-mutation-admission'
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
import { createStructuredAgentSessionHostStatusFeed } from '../../observations/structured-agent-session-host-status-feed'
import type { StructuredAgentSessionChildWorkProducer } from '../../observations/structured-agent-session-subagent-rows'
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
  private readonly turnCompletionFeed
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
    this.requestFailures = createRequestFailures(sessions, deps, usageLimit, this.readUsageLimitCut)
    this.savedStatus = new StructuredAgentSessionSavedStatus(deps)
    this.statusFeed = createStructuredAgentSessionHostStatusFeed({
      onPublished: this.savedStatus.observe,
      sessions,
      starting,
      now,
      currentWork: (sessionId, journal) => this.currentWork(sessionId, journal),
      deps,
      onAgentStarted,
      onChildWorkChanged,
      readUsageLimitContinue: usageLimit?.read,
      switchHoldsEnd: usageLimit?.holdsEnd
    })
    this.turnCompletionFeed = new StructuredAgentSessionTurnCompletionFeed({
      sessions,
      now,
      readStatusState: async (sessionId, journal) =>
        (await this.journalProjection(sessionId, journal))?.state ?? null,
      readChildWork: (sessionId) => this.statusFeed.readChildWork(sessionId),
      readAsyncQuestionsSkippedThrough: (sessionId) =>
        this.deps().store.getRecord(sessionId)?.asyncQuestionsSkippedThrough,
      switchHeld: usageLimit?.held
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
      readCommands: (sessionId, commandsOnRequest) =>
        this.readCommands(sessionId, commandsOnRequest),
      readQueuePublication: (sessionId, work, inLane) =>
        tryReadQueuePublication(
          sessions.get(sessionId)?.journal,
          structuredQueueSendGate({ store: this.deps().store, sessions }, sessionId, now, work),
          inLane
        ),
      readBackgroundTasks,
      onJournalPublished: (sessionId, journal) => this.publishJournal(sessionId, journal),
      readCurrentWork: (sessionId, journal) => this.currentWork(sessionId, journal),
      readWorkFrame: (sessionId, journal, rows) =>
        this.statusFeed.journalProjection.workFrame(sessionId, journal, rows),
      onPromptSuggestionInterest: (sessionId, wanted) =>
        this.deps().adapter.promptSuggestionInterestChanged?.(sessionId, wanted)
    })
  }

  watchAtRestCommands(adapter: StructuredAgentSessionHostDeps['adapter']): void {
    this.stopAtRestCommandUpdates =
      adapter.atRestCommands?.onChange((change) =>
        this.subscribers.republishCommands(
          change
            ? (sessionId) => {
                const record = this.deps().store.getRecord(sessionId)
                return record != null && change.retired(record)
              }
            : undefined
        )
      ) ?? (() => undefined)
  }

  readCommands = this.commandReads.read

  readCommandsSettled = this.commandReads.settled

  readUsageLimitCut = async (id: string, sweep = false) => {
    const p = await this.journalProjection(id)
    return p?.usageLimitCut ?? (sweep ? p?.signedOutContinue : null) ?? null
  }

  /** A settled switch hold's end, read again: status without the hold, and its completion. */
  reobserveTurnEnd = (id: string): void =>
    void this.statusFeed.publish(id, undefined, undefined, this.observeTurnCompletion)

  replayTurnFailure = (id: string, turnItemId: string) =>
    this.requestFailures.replayTurnFailure(id, turnItemId)

  drainStatusWrites = (): Promise<void> => this.savedStatus.drain()

  drainChildWork = (sessionId?: string): Promise<void> => this.statusFeed.drainChildWork(sessionId)

  publishSavedStatusGroup: StructuredAgentSessionStatusFeed['publishSavedGroup'] = (visit) =>
    this.statusFeed.publishSavedGroup(visit)

  publishStatus = (sessionId: string): void => this.statusFeed.publish(sessionId)

  publishConversationName = (id: string): void => this.statusFeed.publishConversationName(id)

  publishRecordNotes = (sessionId: string): void => this.statusFeed.publishRecordNotes(sessionId)

  private readonly observeTurnCompletion: NonNullable<
    Parameters<StructuredAgentSessionStatusFeed['publish']>[3]
  > = (projection, sessionId) => this.turnCompletionFeed.observeProjection(sessionId, projection)

  publishChildWork = (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ): void => {
    this.statusFeed.publishChildWork(sessionId, evidence, producer, this.observeTurnCompletion)
    this.sessions.get(sessionId)?.workChanged?.()
  }

  readStopping = async (sessionId: string): Promise<boolean> => {
    const projection = await this.journalProjection(sessionId)
    return projection?.stopping === true && projection.state.summary.status === 'working'
  }

  readChildWork = (sessionId: string): AgentChildWorkView[] | undefined =>
    this.statusFeed.readChildWork(sessionId)

  readCommandDetail = (id: string, child: string) => this.statusFeed.readCommandDetail(id, child)

  childWorkOpen = (sessionId: string): boolean => this.statusFeed.childWorkOpen(sessionId)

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
    this.publications?.publish(sessionId, 'operational')
    if (options.restate) {
      const fence = structuredAgentSessionConversationFence(this.deps().store, sessionId)
      this.subscribers.snapshot(sessionId, journal, fence)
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

  /** A live chat's current work as of its last status publish; sync, for bot readers. */
  readPublishedWork = (sessionId: string) => this.statusFeed.readPublishedWork(sessionId)

  subscribeTurnCompletions = (subscriber: TurnCompletionSubscriber): (() => void) =>
    this.turnCompletionFeed.subscribe(subscriber)

  /** Closing handles retains session-list rows; agent-status retains them only while tabs need them. */
  closeSession(sessionId: string, options: { listed: boolean }): void {
    this.subscribers.contextUsage.publish(sessionId, null)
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
    await this.drainChildWork()
    await this.drainStatusWrites()
    this.requestFailures.clear()
    this.stopAtRestCommandUpdates()
    this.sendSettlement.closeAll()
    this.turnCompletionFeed.clear()
    this.journalObservers.clear()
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

  private requireJournal(sessionId: string): AgentSessionJournal {
    const journal = this.sessions.get(sessionId)?.journal
    if (!journal) {
      throw new AgentSessionRefusalError(AGENT_SESSION_NOT_ATTACHED)
    }
    return journal
  }
}
