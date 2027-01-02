import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { mergeLiveContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isJournalNeedsConversionError } from '../../agent-session-journal/journal-sql-failure'
import {
  journalSqlReads,
  type JournalSqlReads
} from '../../agent-session-journal/journal-sql-reads'
import { workspaceConversationKeys } from '../../../runtime/agent-session/records/agent-session-conversation-key-index'
import type { ChatMoveCut } from '#shared/native-chat/chat-move-reason'
import * as usageLimit from '../recovery/structured-agent-session-host-background'
import { createStructuredAgentSessionConversationReads } from './structured-agent-session-conversation-reads'
import { createStructuredAgentSessionHostContexts } from './structured-agent-session-host-contexts'
import { continuationContextReader as contextReader } from '../recovery/structured-agent-session-continuation-context'
import { structuredAgentStartJournal } from '../acquisition/structured-agent-start-journal'
import { StructuredConversationCommandController as CommandController } from '../operations/structured-conversation-command-controller'

import { createStartupRecovery } from '../recovery/structured-agent-session-restart-reconcile'
import { StructuredAgentSessionTaskQueue } from './structured-agent-session-task-queue'
import { refreshHistoryBeforeSend } from './structured-agent-session-send-history-refresh'
import { StructuredAgentSessionHostRuntimeState } from './structured-agent-session-host-runtime-state'
import { structuredAgentSessionEntryDelegates } from '../acquisition/structured-agent-session-entry-delegates'
import { claimStructuredAgentSessionAgent as claimAgent } from '../startup/structured-agent-session-agent-start'
import * as mutationWiring from './structured-agent-session-host-mutation-wiring'
import * as lifetime from '../termination/structured-agent-session-conversation-lifetime'
import { createStructuredAgentSessionTabSurface as createTabs } from './structured-agent-session-host-tabs'
import { flushStructuredAgentSessionHost } from '../termination/structured-agent-session-host-teardown'
import type * as HostTypes from './structured-agent-session-host-types'
import { StructuredAgentSessionEventRecovery as EventRecovery } from '../termination/structured-agent-session-event-recovery'
import { StructuredAgentSessionBackgroundTaskChannel as Background } from '../publication/subscribers/structured-agent-session-background-task-channel'
import { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import { createStructuredAgentSessionPublicationWiring } from './structured-agent-session-publication-wiring'
import * as resume from '../recovery/structured-agent-session-restart-resume-host'
import { structuredAgentSessionHostRestartResumeSurfaces } from '../recovery/structured-agent-session-restart-resume-wiring'
import * as conversation from '../delivery/structured-agent-session-host-delivery'
import { wireStructuredAgentSessionQueuedMessages as wireQueuedMessages } from '../delivery/structured-agent-session-queued-wiring'
import * as sessionLogger from './structured-agent-session-logger'
import { createStructuredAgentSessionWorkspaceSleeper } from '../termination/structured-agent-session-workspace-sleep'
import { assessUpdateChats } from '../termination/structured-agent-session-update'
import { rewindCheckpointsAsMovedChat } from '../../checkpoints/rewind-checkpoint-moved-chat'
import { createStructuredAgentSessionRewindCheckpoints as createCheckpoints } from '../../checkpoints/rewind-checkpoint-host'

import { stopForMove, continueAfterMove } from './structured-agent-session-chat-move'
import { moveAccount, type AccountMove } from './structured-agent-session-manual-account-move'
import { firstStartFellBackToAsk } from '../startup/structured-agent-session-refused-auto-fallback'
import {
  keptRunningProviderRelayPid,
  providerRelayRunUnknown
} from '../../../provider-relay/app-provider-relays'

/** Callers use `reads`, `tabs`, `queued` and `mutations` directly; only private collaborators are forwarded. */
export class StructuredAgentSessionHost {
  stopForMove(sessionId: string, moveId: string) {
    return stopForMove(this.collaborators(), sessionId, moveId)
  }

  continueAfterMove(sessionId: string, cut: ChatMoveCut | null, destination: 'here' | 'there') {
    return continueAfterMove(this, this.collaborators(), sessionId, cut, destination)
  }

  moveAccount = (input: AccountMove) => moveAccount(this, this.collaborators(), input)
  private readonly conversationCommands = new CommandController(
    () => this.mutationContext(),
    this,
    (sessionId) => refreshHistoryBeforeSend(this.contexts.readsContext(), sessionId)
  )
  private readonly sessions = createStructuredAgentSessionPublicationWiring({
    client: () => this.clientDelivery,
    delivery: () => this.conversationDelivery,
    opened: (id) => usageLimit.opened(this.usageLimitContinue, this.queued, id),
    workChanged: (id) => this.runtimeState.refreshActivity(id),
    deps: () => this.deps,
    now: () => this.now(),
    observeRows: () => this.checkpoints.wrapObserveCommittedRows(this.deps.observeCommittedRows)
  })
  readonly queued = wireQueuedMessages(this.sessions, () => this.mutationContext())
  // Journal publication renews idle activity.
  private readonly clientDelivery = new StructuredAgentSessionClientDelivery(
    this.sessions,
    () => this.now(),
    () => this.deps,
    this.queued,
    (sessionId) => this.restartResume.onAgentStarted(sessionId),
    (sessionId) => {
      this.background.publish(sessionId)
      if (!this.clientDelivery.childWorkOpen(sessionId)) {
        if (this.conversationDelivery?.hasPendingOffAccount(sessionId)) {
          this.conversationDelivery.retryOffAccount(sessionId)
        }
        this.conversationDelivery?.notifyWorkCleared(sessionId)
      }
    },
    (sessionId) => this.background.read(sessionId),
    (sessionId) => this.runtimeState?.startFlights.projectsStarting(sessionId) ?? false,
    this.sessions,
    usageLimit.deliveryHooks(this),
    (id, readers) => this.runtimeState?.currentEventSink(id)?.liveText(readers) ?? []
  )
  private readonly tasks = new StructuredAgentSessionTaskQueue()
  private readonly runtimeState: StructuredAgentSessionHostRuntimeState
  private readonly startup: ReturnType<typeof createStartupRecovery>
  readonly reconcileRestartLeases = () => this.startup.reconcileRestartLeases()
  private readonly lifetime: HostTypes.StructuredAgentSessionConversationLifetime
  private readonly conversationDelivery: conversation.StructuredAgentSessionConversationDelivery
  readonly eventRecovery: EventRecovery
  private readonly background: Background
  private readonly checkpoints = rewindCheckpointsAsMovedChat(
    createCheckpoints(() => this.collaborators()),
    (sessionId) => this.deps.store.getRecord(sessionId)
  )
  readonly restartResume: ReturnType<typeof resume.createStructuredAgentSessionRestartResume>

  readonly usageLimitContinue: ReturnType<typeof usageLimit.start>

  constructor(readonly deps: HostTypes.StructuredAgentSessionHostDeps) {
    // Collaborators share a logger wrapper that cannot fail the operation it reports.
    this.deps = deps = sessionLogger.withNeverThrowingLogger(deps)
    deps.rewindCheckpoints = this.checkpoints
    this.clientDelivery.watchAtRestCommands(deps.adapter)
    this.background = new Background(
      deps,
      this.sessions,
      this.clientDelivery.subscribers,
      (sessionId) => this.lifetime.conversation(sessionId),
      this.clientDelivery.readCurrentWork,
      this.clientDelivery,
      () => this.lifetime.signal
    )
    this.runtimeState = new StructuredAgentSessionHostRuntimeState(
      deps,
      this.sessions,
      (id, e) => this.eventRecovery.recoverAfterSinkFailure(id, e),
      (expired) => this.lifetime.expireStartup(expired),
      (id) => this.conversationDelivery?.loop.isRunning(id) ?? false,
      this.clientDelivery,
      (id) => this.conversationDelivery?.retryOffAccount(id)
    )
    this.conversationDelivery = conversation.createStructuredAgentSessionConversationDelivery({
      deps,
      runtimeState: this.runtimeState,
      sessions: this.sessions,
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      // Quit drains tracked starts before eviction so their children are stopped.
      trackStart: (start) => this.tasks.trackAttach(start),
      startProviderChild: (id, send) => claimAgent(this.attachContext(), id, send.clientMessageId),
      readiness: (id, child) => this.runtimeState.startupAttempts.readiness(id, child),
      stopAgent: (id, ending) => this.lifetime.stopAgent(id, ending),
      reattachKept: (...args) => this.mutations.reattachKept(...args),
      clientDelivery: this.clientDelivery,
      captureTurnBaseline: this.checkpoints.captureTurnBaseline
    })
    this.startup = createStartupRecovery(deps, this.runtimeState.reconcileLeases, this.runtimeState)
    this.eventRecovery = new EventRecovery({
      deps,
      store: deps.store,
      sessions: this.sessions,
      flushLifecycle: (sessionId) => this.runtimeState.lifecycleBarrier(sessionId),
      publishStatus: this.clientDelivery.publishStatusAndSettlement,
      generationEnded: this.clientDelivery.publishGenerationEnded,
      serialize: (sessionId, task) => this.tasks.trackAttach(this.serialize(sessionId, task)),
      now: () => this.now(),
      runtimeState: this.runtimeState,
      wakeDelivery: (sessionId) => this.conversationDelivery.loop.wake(sessionId),
      failStartingChild: (...args) => this.lifetime.failStartingChild(...args),
      trackOpen: (open) => this.tasks.trackAttach(open)
    })
    this.restartResume = resume.createStructuredAgentSessionRestartResume(
      deps,
      this.sessions,
      structuredAgentSessionHostRestartResumeSurfaces(this, this.clientDelivery, this.now)
    )
    this.lifetime = lifetime.createStructuredAgentSessionConversationLifetime({
      context: () => this.lifetimeContext(),
      sessions: this.sessions,
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      open: (id) => this.conversationDelivery.open(id, { signal: this.lifetime.signal }),
      // In-flight starts count as execution before a child is indexed.
      deliveryActive: (id) => this.runtimeState.hasDeliveryWork(id),
      closeStatus: usageLimit.closeStatus(() => this.usageLimitContinue, this.tabs),
      childWorkOpen: this.clientDelivery.childWorkOpen,
      tellTurnEnd: this.clientDelivery.reobserveTurnEnd,
      viewed: (sessionId) => this.clientDelivery.subscribers.subscriberCount(sessionId) > 0
    })
    this.continuationContext = contextReader(deps, this.lifetime.conversation)
    this.usageLimitContinue = usageLimit.start(this.mutationContext(), this, this.collaborators())
    this.runtimeState.startLeaseRenewal()
    this.lifetime.idleSweep.start()
  }

  private now = (): number => this.deps.now?.() ?? Date.now()

  async withClosedMoveJournal<T>(id: string, run: () => Promise<T>): Promise<T> {
    const reopen = this.sessions.has(id)
    if (!(await this.closeForMove(id))) {
      throw new Error('chat_move_busy')
    }
    try {
      return await run()
    } finally {
      if (reopen) {
        const session = await this.conversationDelivery.open(id, { signal: this.lifetime.signal })
        if (session) {
          // Recovery commits before adoption, so existing viewers missed its frames.
          this.clientDelivery.subscribers.deliverFrames(id, session.journal)
        }
      }
    }
  }

  private closeForMove = async (id: string) => {
    const session = this.sessions.get(id)
    if (session?.journal.locked) {
      this.sessions.delete(id)
      await session.journal.close()
      return true
    }
    if (
      this.runtimeState.hasDeliveryWork(id) ||
      this.startingSessionIds().includes(id) ||
      this.clientDelivery.childWorkOpen(id) ||
      session?.child ||
      this.deps.adapter.holdsDispatch?.(id)
    ) {
      return false
    }
    const work = await this.currentWork(id)
    if (work?.working() || work?.actionablePromptIds().length) {
      return false
    }
    return !this.sessions.has(id) || this.lifetime.closeConversation(id)
  }
  hasSession = (sessionId: string): boolean => this.sessions.has(sessionId)
  /** False only when in-memory host state shows no turn a post could join, as last read. */
  mayHaveRunningTurn = (sessionId: string): boolean => {
    const session = this.sessions.get(sessionId)
    return (
      !session ||
      session.activityRead !== undefined ||
      session.journal.commitsInFlight > 0 ||
      this.runtimeState.hasDeliveryWork(sessionId, 'execution') ||
      this.runtimeState.hasDirectActivity(sessionId) ||
      this.clientDelivery.readPublishedWork(sessionId)?.activeTurn != null ||
      providerRelayRunUnknown(sessionId) ||
      keptRunningProviderRelayPid(sessionId) !== null
    )
  }
  firstStartFellBackToAsk = (sessionId: string): boolean =>
    firstStartFellBackToAsk(this.sessions.get(sessionId) ?? null)
  loadedSessionIds = this.sessions.loadedSessionIds
  startingSessionIds = (): string[] => [
    ...new Set([
      ...this.runtimeState.startFlights.startingSessionIds(),
      ...this.runtimeState.acquireAborts.activeSessionIds()
    ])
  ]
  chatSessionCount = (): number => this.runtimeState.startFlights.countWith(this.loadedSessionIds())
  assessUpdateChats = (stillFenced?: () => boolean, allowRestartResume?: boolean) =>
    assessUpdateChats(this.collaborators(), stillFenced, allowRestartResume)
  private readonly contexts = createStructuredAgentSessionHostContexts(() => ({
    deps: this.deps,
    tasks: this.tasks,
    lifetime: this.lifetime,
    sessions: this.sessions,
    conversationDelivery: this.conversationDelivery,
    runtimeState: this.runtimeState,
    clientDelivery: this.clientDelivery,
    eventRecovery: this.eventRecovery,
    serialize: this.serialize,
    now: () => this.now()
  }))
  readonly reads = createStructuredAgentSessionConversationReads(this.contexts.readsContext)
  releaseOffAccount = (...a: [string, () => boolean]) => this.conversationDelivery.offAccount(...a)

  handleAdapterEvent = (e: Parameters<EventRecovery['handle']>[0]) => this.eventRecovery.handle(e)

  private lifetimeContext = this.contexts.lifetimeContext
  private attachContext = this.contexts.attachContext
  /** Release resources; user-close cancels cut turns, while eviction leaves their failure reportable. */
  close: typeof this.lifetime.close = (...args) => this.lifetime.close(...args)

  /** Stop a finished background run's agent now, as the idle sweep would; owed work keeps it, and
   *  so does a viewer unless `anyway`. */
  releaseIdleSession = (...a: [string, boolean?, string?]) => this.lifetime.idleSweep.release(...a)

  /** Ends the agents running in a local folder, also one that waits for its workers. Chats and queues
   *  stay as they are: the next message starts an agent again. Waits for no chat of another folder. */
  endAgentsIn = async (workspaceId: string): Promise<void> => {
    const { store } = this.deps
    const ids = new Set([
      ...store.conversationIdsKeyedBy(workspaceConversationKeys, workspaceId),
      ...this.tasks.pendingMembers(workspaceId, LOCAL_EXECUTION_HOST_ID)
    ])
    const ends = [...ids].map((id) =>
      this.serialize(id, async () => {
        // Read again in its lane: it may have moved, or only now have been created here.
        const location = store.getConversation(id)?.location
        if (
          location?.workspaceId === workspaceId &&
          location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
          this.sessions.get(id)?.child
        ) {
          await this.lifetime.stopAgent(id, {
            cause: 'evict',
            evictedBy: 'bot-folder-move',
            resting: true
          })
        }
      })
    )
    await Promise.allSettled(ends)
  }

  /** Stop hidden children too, using one bounded host snapshot. */
  sleepWorkspace = createStructuredAgentSessionWorkspaceSleeper(() => this.collaborators())

  serializeCreateIntent = this.tasks.serializeCreateIntent.bind(this.tasks)

  private recoverStartup = (ids: readonly string[]) => this.startup.recover(ids)
  readonly tabs = createTabs(this, this.sessions, this.clientDelivery, this.recoverStartup)

  drainStatusWrites = this.clientDelivery.drainStatusWrites

  /** The chat's conversation lane: opens, attaches and creates hold it, so open-or-absent is exact. */
  serialize = this.tasks.serialize.bind(this.tasks)
  withForkSourceAdmission = this.serialize

  private readonly entry = structuredAgentSessionEntryDelegates(() => this.attachContext())
  attach = this.entry.attach
  create = this.entry.create

  /** Barrier for streamed event writes; `landed` waits for admitted writes only (relay acks). */
  flushStreamedEvents = (id: string, landed?: true) => this.runtimeState.flushEventSink(id, landed)

  /** Quit stops delivery and queued-card handover. */
  stopDelivery = () => {
    this.clientDelivery.stopDelivery()
    ;[this.conversationDelivery, this.queued.drain, this.background].forEach((d) => d.dispose())
    ;[this.usageLimitContinue, this.idleCompaction, this.checkpoints].forEach((d) => d.dispose())
  }

  async flushAllStreamedEvents(options?: { trigger?: 'quit' | 'update' }): Promise<void> {
    this.stopDelivery()
    await flushStructuredAgentSessionHost({
      ...this.lifetimeContext(),
      ...this.collaborators(),
      idleSweep: this.lifetime,
      restartResume: this.restartResume,
      trigger: options?.trigger ?? 'quit'
    }).finally(() => this.clientDelivery.closeAll())
  }

  private mutationContext = () =>
    mutationWiring.createStructuredAgentSessionHostMutationContext({
      ...this.collaborators(),
      queued: this.queued,
      attachContext: () => this.attachContext(),
      trackProviderOperation: (operation) => this.tasks.trackAttach(operation)
    })

  send = this.conversationCommands.send
  closeLostSend = this.conversationCommands.closeLostSend

  waitForSendSettlement = this.clientDelivery.waitForSendSettlement

  readonly mutations = mutationWiring.structuredAgentSessionMutationDelegates(
    this.mutationContext,
    this.attachContext
  )

  checkRewindCheckpoint = this.checkpoints.checkRewindCheckpoint
  deleteSessionCheckpoints = this.checkpoints.deleteSessionCheckpoints

  conversationCommand = this.conversationCommands.run

  handoffStatus = (sessionId: string) => this.background.handoffStatus(sessionId)

  history: Background['history'] = (...args) => this.background.history(...args)

  readonly continuationContext: ReturnType<typeof contextReader>

  /** Opens the conversation at rest, starting no agent; Orca's own notes write through it. */
  conversation = (sessionId: string) => this.lifetime.conversation(sessionId)
  observeConversationPublications = this.sessions.observeConversationPublications
  forkBoundary: Background['forkBoundary'] = (...a) => this.background.forkBoundary(...a)
  savedContent = (sessionId: string) => this.background.savedContent(sessionId)
  /** A conversation's bounded journal reads, opened at rest. */
  journalReads = async (id: string) => (await this.conversation(id)).journal.reads
  /** Bounded WAL reader-pool read without opening an unloaded chat; opens only to convert a legacy chat. */
  readJournal = async <T>(
    sessionId: string,
    read: (reads: JournalSqlReads) => Promise<T>
  ): Promise<T> => {
    this.lifetime.signal.throwIfAborted()
    const open = this.sessions.get(sessionId)
    if (open) {
      return read(open.journal.reads)
    }
    if (!this.deps.store.getConversation(sessionId)) {
      return read(await this.journalReads(sessionId))
    }
    try {
      return await read(journalSqlReads(this.deps.journalDatabase.readers, sessionId))
    } catch (error) {
      if (!isJournalNeedsConversionError(error)) {
        throw error
      }
      return read(await this.journalReads(sessionId))
    }
  }
  historyItem = (id: string, itemId: string) => this.background.historyItem(id, itemId)
  conversationOutline = (sessionId: string) => this.background.conversationOutline(sessionId)

  private readonly startJournal = structuredAgentStartJournal(() => this.deps, this.conversation)
  captureAgentStartDestination = this.startJournal.captureAgentStartDestination
  appendAgentStart = this.startJournal.appendAgentStart

  currentWork = this.clientDelivery.readCurrentWork
  readCurrentRequests: Background['currentRequests'] = (req) => this.background.currentRequests(req)

  observeJournalPublications = this.clientDelivery.observeJournalPublications

  subscribe: Background['subscribe'] = (i) => this.reads.subscribe(i, this.background)

  publishWorkChanged: (sessionId: string) => void = this.clientDelivery.publishGenerationEnded
  publishBackgroundTasks = (sessionId: string): void => this.background.publish(sessionId)
  commandDetail: Background['commandDetail'] = (...a) => this.background.commandDetail(...a)

  publishChildWorkEvidence = this.clientDelivery.publishChildWork
  hasChildWorkOpen = this.clientDelivery.childWorkOpen
  publishPromptSuggestion: StructuredAgentSessionClientDelivery['subscribers']['promptSuggestions']['publish'] =
    (id, s) => this.clientDelivery.subscribers.promptSuggestions.publish(id, s)
  /** Latest retained context usage for `sessionId` with any live mid-turn overlay applied. */
  readLatestContextUsage = async (sessionId: string): Promise<AgentSessionContextUsage | null> => {
    const live = this.clientDelivery.subscribers.contextUsage.latest(sessionId)
    if (!this.sessions.get(sessionId) && !this.deps.store.getConversation(sessionId)) {
      return live
    }
    let retained: AgentSessionContextUsage | null
    try {
      retained =
        (await this.readJournal(sessionId, (reads) => reads.optionsContext(true))).contextUsage ??
        null
    } catch (error) {
      if (live?.used) {
        return live
      }
      throw error
    }
    if (!retained) {
      return live
    }
    const merged = mergeLiveContextUsage(retained, live)
    return merged.used || merged.window ? merged : null
  }
  unsubscribe = (id: string, key: string): void => this.clientDelivery.subscribers.close(id, key)

  subscribeStatus = this.clientDelivery.subscribeStatus
  publishConversationName = this.clientDelivery.publishConversationName

  subscribeTurnCompletions = this.clientDelivery.subscribeTurnCompletions
  private readonly idleCompaction = usageLimit.startIdleCompaction(this.mutationContext, this)
  readStatusSummary = this.clientDelivery.readStatusSummary
  willAskAgain = this.clientDelivery.turnCompletionFeed.reopened.willAsk
  /** The usage-limit continue as the journal stands now, ahead of the next status publish. */
  readUsageLimitContinue = async (id: string) =>
    this.usageLimitContinue.readState(id, await this.clientDelivery.readUsageLimitCut(id, true))
  publishedWork = this.clientDelivery.readPublishedWork

  private collaborators = this.contexts.collaborators
  collaboratorsForTests = this.collaborators
}
