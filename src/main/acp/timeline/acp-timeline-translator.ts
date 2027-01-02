import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpNotificationEnvelopeSchema, type AcpSessionEvent } from '../protocol/acp-session-events'
import { AcpContextTimeline } from './acp-context-usage'
import { AcpThreadGoalTimeline } from './acp-thread-goal-timeline'
import { AcpBackgroundTaskTimeline, type AcpLocalPidProbe } from './acp-background-task-timeline'
import { AcpIdleWork } from './acp-idle-work'
import { AcpAgentTurns } from './acp-agent-turns'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import type {
  AcpDialect,
  AcpDialectNotification,
  AcpPromptCancel,
  AcpTurnEnding
} from '../acp-dialects/acp-dialect'
import { acpRowNotification } from '../acp-dialects/acp-update-normalization-dialect'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'
import { acpTurnEndEvents, AcpPromptTurns, type AcpPromptOpening } from './acp-prompt-turns'

import { acpSteerReadRequest, translateAcpRequest } from '../requests/acp-timeline-requests'
import { isSettledCompactionTurn } from '../turns/acp-compaction-turn'
import type { AcpSteerReadRequest } from '../turns/acp-steer-read-point'
import { AcpUrlElicitations } from '../requests/acp-url-elicitation'
import {
  acpExtensionSideEvents,
  isAcpSubstantiveUpdate,
  translatePreparedAcpSessionUpdate,
  type AcpPreparedSessionUpdateContext
} from './acp-session-update'
import { AcpSubagents } from './acp-subagents'
import { AcpChildSessions } from './acp-child-sessions'
import { AcpTimelineOwnership } from './acp-timeline-ownership'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import { AcpTurnFailures } from './acp-turn-failures'
import { acpAuthenticationRequired, acpPromptErrorDetail } from '../turns/acp-prompt-failure'
import type { AcpTextDrop } from './acp-turn-messages'
import type { PendingAcpFailureNotice } from './acp-provisional-failure-notices'
import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'

export type AcpTimelineTranslatorOptions = {
  sessionId: string
  dialect?: AcpDialect
  agentName?: string
  onTextDropped?: (drop: AcpTextDrop) => void
  /** Number every turn's messages: a relayed agent's rows outlive the acquisition, and its
   *  replay rewrites the rows it saved. */
  numbersMessages?: boolean
  /** Present only when the provider child shares this OS PID namespace. */
  probeLocalPid?: AcpLocalPidProbe
  workingContextWindow?: (reported: number) => number
}

/** Consume frames once; callers retry returned events. State lasts only for this provider child. */
export class AcpTimelineTranslator {
  readonly providerSessionId: string
  readonly injectsPromptIdentity: boolean
  readonly dialect: AcpDialect
  private readonly prompts: AcpPromptTurns
  readonly backgroundTasks: AcpBackgroundTaskTimeline
  /** Drained by the lane in journal order. */
  readonly subagents = new AcpSubagents()
  readonly idleWork = new AcpIdleWork()
  readonly children: AcpChildSessions
  readonly ownership: AcpTimelineOwnership
  private readonly started = new BoundedMap<string, true>({ maxEntries: 128 })
  readonly elicitations = new AcpUrlElicitations()
  readonly failures: AcpTurnFailures
  readonly context: AcpContextTimeline
  protected activeTurn?: string
  /** Sees each live update of the session's own before it joins a turn. */
  beforeUpdate?: (update: SessionUpdate | undefined) => void
  /** Runs for a card this session's own agent opens live, before the card joins a turn. */
  beforeRequest?: (request: AcpSteerReadRequest) => void
  onHeldFailure?: (stillHeld: () => boolean) => void
  private scheduleHoldUntil?: number
  private readonly agentTurns: AcpAgentTurns
  private readonly updateContext: AcpPreparedSessionUpdateContext

  constructor(private readonly options: AcpTimelineTranslatorOptions) {
    this.dialect = options.dialect ?? GENERIC_ACP_DIALECT
    this.context = new AcpContextTimeline(options.workingContextWindow)
    this.ownership = new AcpTimelineOwnership(this.dialect)
    this.providerSessionId = options.sessionId
    this.injectsPromptIdentity = this.dialect.injectedPromptIdentity === true
    const { sessionId, agentName } = options
    const activeTurn = () => this.prompts.current?.turn ?? this.activeTurn
    this.failures = new AcpTurnFailures(sessionId, this.dialect, agentName, activeTurn)
    const { tools, messages } = this.ownership
    this.backgroundTasks = new AcpBackgroundTaskTimeline(tools, options.probeLocalPid)
    this.prompts = new AcpPromptTurns(sessionId, this.dialect, agentName)
    this.children = new AcpChildSessions(sessionId, this.dialect, this.subagents, tools)
    this.agentTurns = new AcpAgentTurns(this.dialect, tools, this.backgroundTasks, messages)
    this.updateContext = {
      ownership: this.ownership,
      running: () => this.prompts.current?.turn,
      numbersMessages: options.numbersMessages === true,
      usage: this.context,
      dialect: this.dialect,
      backgroundTasks: this.backgroundTasks,
      subagents: this.subagents,
      idleWork: this.idleWork,
      threadGoal: new AcpThreadGoalTimeline(),
      failures: this.failures
    }
  }

  dispose(): void {
    this.failures.provisional.dispose()
    this.failures.onDispose?.()
    this.prompts.dispose()
    this.ownership.dispose()
    this.children.dispose()
    this.backgroundTasks.clear()
    this.subagents.dispose()
    this.idleWork.clear()
  }

  publication = (): (() => void) | undefined => this.ownership.publication()

  /** Use the host's command turn for compaction; inject prompt identity only when supported. */
  openPrompt(
    clientMessageId: string,
    at: number,
    ...open: AcpPromptOpening
  ): { promptId: string; events: ProviderTimelineEvent[] } {
    if (this.context.loading) {
      throw new Error('ACP prompt overlaps a prompt or load')
    }
    const prompt = this.prompts.open(clientMessageId, at, open[0], open[1])
    this.backgroundTasks.touchWakePinned(at)
    this.ownership.messages.opened(prompt.promptId, this.options.numbersMessages === true, open[2])
    this.agentTurns.resume()
    if (this.prompts.current?.opened) {
      this.ownership.operation().open(prompt.promptId)
    }
    return prompt
  }

  /** The lane ends unprompted work on quiet, Stop or a send. */
  endAgentTurn(at: number, stopReason = 'end_turn', cancel?: AcpPromptCancel, durationMs?: number) {
    const turn = this.agentTurns.take(this.activeTurn, at, stopReason)
    return turn
      ? this.endTurn(turn, {
          stopReason,
          at,
          ...(cancel ? { cancel } : {}),
          ...(durationMs === undefined ? {} : { durationMs })
        })
      : []
  }

  usageLimitWork(now: number) {
    return this.ownership.tools.backgrounded.usageLimitWork(
      now,
      this.dialect.canOutliveFailedTurn,
      this.scheduleHoldUntil
    )
  }

  isSyntheticBackgroundTask = (taskId: string): boolean => this.ownership.tools.backgrounds(taskId)

  /** The running calls of the turn the agent began itself; null when none is open. */
  agentTurnCalls = () => this.agentTurns.calls(this.activeTurn)

  promptResult(
    clientMessageId: string,
    { stopReason, _meta }: PromptResponse,
    at: number,
    cancel?: AcpPromptCancel,
    nextTurn?: string
  ): ProviderTimelineEvent[] {
    const hookBlock = this.dialect.hookBlock?.(_meta)
    const end = this.finishPrompt(clientMessageId, { stopReason, at, hookBlock, cancel, nextTurn })
    return [...end, ...this.context.promptResult(_meta, at, this.dialect, this.providerSessionId)]
  }

  /** Only agent-authored failures supply diagnostic text; connection loss is handled separately. */
  promptFailed(clientMessageId: string, error: Error, at: number): ProviderTimelineEvent[] {
    const result = this.prompts.failure(clientMessageId, error, at, this.failures)
    return Array.isArray(result) ? result : this.finishPrompt(clientMessageId, result)
  }

  sessionLost = (error: AcpAgentError): boolean =>
    this.dialect.sessionLost?.(error, this.options.sessionId) === true

  authenticationRequired = (error: unknown) => acpAuthenticationRequired(this.dialect, error)

  /** Return the agent's refusal before turn open; afterward the error belongs to `promptFailed`. */
  promptRefused(clientMessageId: string, error: AcpAgentError): string | null {
    if (!this.prompts.refuse(clientMessageId)) {
      return null
    }
    const detail = acpPromptErrorDetail(this.dialect, error)
    const failureText = acpErrorDataWords(error.data) || detail
    if (failureText) {
      this.failures.onFailureText?.(failureText)
    }
    return detail
  }

  private finishPrompt(clientMessageId: string, ending: AcpTurnEnding): ProviderTimelineEvent[] {
    const prompt = this.prompts.current
    if (prompt?.clientMessageId !== clientMessageId) {
      return []
    }
    const events = this.start(prompt.turn, ending.at)
    events.push(...this.endTurn(prompt.turn, { ...ending, durationMs: prompt.durationMs }))
    return events
  }

  contextModels = (models: unknown, at: number): ProviderTimelineEvent[] =>
    this.context.models(models, at, this.dialect, { thread: this.options.sessionId })

  /** Discard loaded history except context-window information. */
  beginLoad = (): void => this.context.beginLoad(Boolean(this.prompts.current))

  finishLoad = (): ProviderTimelineEvent[] => this.context.finishLoad()

  reconcileSubagent = (id: string, state: NativeChatSubagentState, at: number) =>
    this.children.reconcile(id, state, at)

  /** Provisionally settle missing tasks; later provider endings may revise the outcome. */
  reconcileBackgroundTask = (taskId: string): ProviderTimelineEvent[] =>
    this.backgroundTasks.reconcile(taskId, this.options.sessionId)

  sessionEvent(event: AcpSessionEvent, at: number): ProviderTimelineEvent[] {
    const params = event.kind === 'known' ? event.notification : event.raw
    return this.notification('session/update', params, at)
  }

  notification(method: string, params: unknown, at: number): ProviderTimelineEvent[] {
    if (this.ownership.disposed) {
      return []
    }
    if (this.elicitations.completes(method, this.dialect)) {
      return this.elicitations.complete(params, at)
    }
    const extension = this.dialect.notification?.(method, params, at)
    const open = () => (this.prompts.current?.opened ? this.prompts.current.turn : this.activeTurn)
    const { loading } = this.context
    const child = this.children.notification(method, params, extension, loading, open(), at)
    if (child) {
      return child
    }
    if (extension?.disposition === 'ignore' || (method !== 'session/update' && !extension)) {
      return []
    }
    const envelope = acpNotificationEnvelopeSchema.safeParse(params)
    const reported =
      method === 'session/update' ? acpRowNotification(params, this.dialect) : undefined
    const markedReplay =
      (envelope.success && envelope.data._meta?.isReplay === true) || extension?.replay === true
    if (markedReplay || (extension?.replay === undefined && loading)) {
      const thread = this.options.sessionId
      return this.context.history(reported?.update, extension?.usage, at, { thread })
    }
    const standard = reported && this.ownership.messages.continued(reported)
    const update = standard?.update
    this.observeReply(extension, reported, standard)
    const opens =
      (update !== undefined && isAcpSubstantiveUpdate(update, this.dialect)) ||
      extension?.end !== undefined ||
      extension?.started === true
    const wakes = opens && extension?.opensWakeTurn !== false
    const offeredTurn = extension?.turn ?? open() ?? this.agentTurns.mint(wakes, at, update)
    const operation = this.ownership.operation()
    const owner = update
      ? this.ownership.messages.owner(offeredTurn, update, operation.settled)
      : { turn: offeredTurn }
    // Host command IDs cannot join provider-keyed turns, even when their late frames outlive `last`.
    const command = owner.turn ?? (extension?.compactionReport && this.prompts.last?.turn)
    const settledCommand = isSettledCompactionTurn(command, this.prompts.current?.turn)
    const compacting = this.prompts.compacting(owner.turn)
    const turn = compacting || settledCommand ? undefined : owner.turn
    const drop = this.ownership.messages.rejection(update, owner, this.options.sessionId, turn)
    if (drop) {
      this.ownership.messages.observe(owner.turn, update)
      this.options.onTextDropped?.(drop)
      return []
    }
    const join = { thread: this.options.sessionId, ...(turn === undefined ? {} : { turn }) }
    const events = turn && opens ? this.start(turn, extension?.at ?? at, operation) : []
    this.agentTurns.commitWake(turn, events)
    this.ownership.messages.observe(owner.turn, update)
    events.push(...acpExtensionSideEvents(extension, join, at, this.updateContext, !!compacting))
    const frame = { turn, at, standard, update, extension, join }
    const absorbed = settledCommand ? [] : this.prompts.absorb(compacting, frame)
    if (absorbed) {
      return [...events, ...absorbed]
    }
    const failure = this.failures.resolveNotification(frame, this.emitStandardUpdate)
    events.push(...failure.events)
    if (failure.handled) {
      this.reportHeldFailure(failure.held, turn)
      return events
    }
    const end = extension?.end
    if (end && turn) {
      if (this.activeTurn !== turn) {
        events.push(...this.failures.ended(turn, { ...end, at }))
      } else if (!this.prompts.awaitsReply(turn, end)) {
        events.push(...this.endTurn(turn, { ...end, at }))
      }
      return events
    }
    if (standard) {
      return [...events, ...this.emitStandardUpdate({ standard, turn, at, join })]
    }
    if (method === 'session/update') {
      events.push({ type: 'provider.frame', frameKind: method, payload: params, join })
    }
    return events
  }

  /** A failure notice is no reply, so it never shows that the agent read a waiting message. */
  private observeReply(
    extension: AcpDialectNotification | undefined,
    ...update: Parameters<AcpTimelineOwnership['messages']['newOutput']>
  ): void {
    if (extension?.disposition !== 'map' || !extension.provisionalFailure) {
      this.beforeUpdate?.(this.ownership.messages.newOutput(...update))
    }
  }

  private reportHeldFailure(held: true | undefined, turn: string | undefined): void {
    if (held && turn !== undefined) {
      this.onHeldFailure?.(() => this.failures.provisional.holds(turn))
    }
  }

  request(method: string, params: unknown, id: string | number) {
    const { sessionId } = this.options
    const options = { sessionId, dialect: this.dialect, tools: this.ownership.tools }
    const translated = translateAcpRequest(method, params, id, options)
    // A card the session's own agent opens live, never on load, before the card joins a turn.
    const read = this.beforeRequest && acpSteerReadRequest(method, params, translated, options)
    if (read && !this.context.loading) {
      this.beforeRequest?.(read)
    }
    return this.elicitations.track(translated)
  }

  /** The running prompt whose end abandons this request, when the agent never withdraws it. */
  abandoningPrompt(method: string, params: unknown): string | undefined {
    return this.dialect.requestEndsWithPrompt?.(method, params)
      ? this.prompts.current?.clientMessageId
      : undefined
  }

  // Write failure reasons before ending the turn so their rows join it.
  private endTurn(turn: string, ending: AcpTurnEnding): ProviderTimelineEvent[] {
    let events = this.prompts.endCompaction(turn, ending, this.failures)
    if (!events) {
      events = this.failures.settlePending(turn, ending.stopReason, this.emitStandardUpdate)
      const resolved = this.failures.ending(turn, ending)
      // A quota notice ends the reply, but leaves commands running just like a normal turn end.
      if (
        this.dialect.inTurnBackgroundExecute &&
        this.failures.usageLimited(turn) &&
        !ending.cancel &&
        ending.stopReason !== 'cancelled'
      ) {
        this.agentTurns.demote(turn, ending.at)
        const join = { thread: this.options.sessionId, turn }
        const commands = this.ownership.tools.background(turn, join, {
          executeOnly: true,
          at: ending.at
        })
        events.push(
          ...commands.events,
          ...this.backgroundTasks.translate(commands.tasks, join, ending.at)
        )
      }
      events.push(
        ...this.agentTurns.background(turn, resolved, this.options.sessionId),
        ...this.failures.ended(turn, ending),
        ...acpTurnEndEvents(this.options.sessionId, turn, resolved)
      )
      if (this.failures.usageLimited(turn)) {
        this.scheduleHoldUntil ??= ending.at + 15 * 60_000
      } else if (resolved.stopReason === 'end_turn' && this.prompts.current?.turn === turn) {
        this.scheduleHoldUntil = undefined
      }
    }
    this.end(turn)
    if (this.prompts.current?.turn === turn) {
      this.prompts.finish()
    }
    return events
  }

  private emitStandardUpdate = (
    entry: Pick<PendingAcpFailureNotice, 'standard' | 'at' | 'join'> & { turn: string | undefined }
  ): ProviderTimelineEvent[] => translatePreparedAcpSessionUpdate(entry, this.updateContext)

  protected start(
    turn: string,
    at: number,
    operation = this.ownership.operation()
  ): ProviderTimelineEvent[] {
    if (
      operation.settled(turn) ||
      (this.prompts.current?.turn !== turn && this.started.has(turn))
    ) {
      return []
    }
    let preempted: ProviderTimelineEvent[] = []
    if (this.activeTurn && this.activeTurn !== turn) {
      preempted = this.agentTurns.preempt(this.activeTurn, at, this.options.sessionId)
      this.end(this.activeTurn)
    }
    operation.open(turn)
    // Late frames must not reopen or retarget a prompt.
    this.started.set(turn, true)
    this.activeTurn = turn
    return [...preempted, ...this.prompts.startOrOpen(turn, at)]
  }

  private end(turn: string): void {
    this.failures.provisional.clearTurn(turn)
    this.ownership.end(turn)
    this.context.clearEmitted()
    if (this.activeTurn === turn) {
      this.activeTurn = undefined
    }
  }
}
