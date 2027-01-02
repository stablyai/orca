import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { PiRpcCompaction } from './rpc-compaction'
import { PiRpcContextUsage } from './rpc-context-usage'
import { PiRpcUsageReadBack } from './rpc-usage-read-back'
import { PiRpcMessages, piRpcExtensionErrorNotice, piRpcSkippedEventNotice } from './rpc-messages'
import { PiRpcPromptDelivery } from './prompts/rpc-prompt-delivery'
import { PiRpcTurnFailure } from './prompts/rpc-assistant-failure'
import { PiRpcIdleCheck } from './rpc-idle-check'
import { piRpcRetryActivity } from './rpc-retry-activity'
import { piRpcSkippedEvent, piRpcToolEventSchema, type PiRpcMessage } from './rpc-protocol'
import { placePiRpcIdleRows, showPiRpcIdleRows } from './rpc-idle-rows'
import type { PiRpcTurnDeps } from './rpc-session-contracts'
import { interpretReplayedPiPromptReply, piTurnEndEvents } from './relay/pi-relay-reattach'

/** Prompt replies can be idless and arrive after dialogs; they have no elapsed-time deadline. */
export class PiRpcTurns {
  readonly usage: PiRpcUsageReadBack
  private readonly messages: PiRpcMessages
  private readonly delivery: PiRpcPromptDelivery
  private readonly idleCheck: PiRpcIdleCheck
  private revision = 0
  private turn = 0
  private active?: string
  private settling = false
  private turnSettling = false
  readonly compaction: PiRpcCompaction
  private stopped = false
  private ended = false
  private adopted?: 'idle' | 'ended'
  private readonly failure = new PiRpcTurnFailure()
  private opening = false

  constructor(private readonly deps: PiRpcTurnDeps) {
    const context = new PiRpcContextUsage(deps, () => (this.stopped ? undefined : this.active))
    this.compaction = new PiRpcCompaction(context, deps)
    this.messages = new PiRpcMessages(deps.generation, context)
    this.usage = new PiRpcUsageReadBack(context, deps, () => this.ended)
    this.idleCheck = new PiRpcIdleCheck({
      request: async () =>
        (await Promise.all([deps.request('get_state'), this.failure.pending]))[0],
      prepareObservation: deps.prepareStateObservation,
      rootExited: deps.rootExited,
      current: (revision) =>
        !this.ended && this.settling && !this.compaction.running && revision === this.revision,
      settled: (state) => {
        deps.onStateObserved?.(state)
        this.usage.modelInForce(state.model ?? undefined)
        this.finish()
      },
      failed: deps.failed
    })
    this.delivery = new PiRpcPromptDelivery({
      send: (frame) =>
        deps.send({ ...frame, streamingBehavior: this.working ? 'steer' : 'followUp' }),
      settled: deps.settled,
      rootExited: deps.rootExited,
      failed: deps.failed,
      accepted: (id, at, held) => {
        deps.accepting?.(id, this.opening)
        this.open(at)
        this.deps.lane.apply([{ type: 'input.accepted', clientMessageId: id, requestedAt: at }])
        this.deps.lane.apply(held)
      },
      commandOnly: () => {
        this.awaitingRunTrigger = false
        this.commandCompleted()
      },
      rejectedAfterAcceptance: (fact) => this.failure.set(fact),
      beforeWrite: () => this.touch(),
      refused: (held) => {
        showPiRpcIdleRows(held, deps)
        if (this.active) {
          this.settling = true
          this.turnSettling = false
          this.idleCheck.schedule(this.revision)
        } else {
          // The refused prompt's rows carry this turn's name, so the next prompt needs a new one.
          this.turn++
        }
      }
    })
  }

  get settlingTurn(): boolean {
    return this.settling && this.turnSettling
  }

  get holdsDispatch(): boolean {
    return this.delivery.holdsDispatch
  }
  get working(): boolean {
    return this.active !== undefined
  }
  get hasRecoverableTurn(): boolean {
    return this.working && !this.stopped && !this.settlingTurn
  }
  get activity(): number {
    return this.revision
  }

  async submit(
    id: string,
    at: number,
    frame: JsonlRpcRecord,
    before?: () => Promise<void>
  ): Promise<AgentSessionDispatchOutcome> {
    if (this.ended) {
      throw new Error('Pi session ended before dispatch')
    }
    return this.delivery.submit(id, at, frame, before)
  }

  receive(frame: JsonlRpcRecord): void {
    if (this.ended) {
      return
    }
    const at = Date.now()
    switch (frame.type) {
      case 'response':
        if (frame.command === 'prompt') {
          if (this.delivery.hasPendingAcknowledgement || !this.deps.reattached) {
            this.delivery.reply(frame)
          } else {
            const replayed = this.active ? interpretReplayedPiPromptReply(frame) : null
            if (replayed) {
              if (replayed.failure) {
                this.failure.set(replayed.failure)
              }
              this.commandCompleted()
            }
          }
        }
        return
      case 'agent_start': {
        // A run Pi starts while idle (an extension wake) opens with its own prompt.
        const idle = !this.active
        this.adopted = undefined
        this.failure.clearTimestamp()
        this.touch()
        this.open(at)
        // From idle, the send this run takes opened the turn; it joined none.
        this.opening = idle
        this.awaitingRunTrigger = this.delivery.consumeNext() || idle
        this.opening = false
        return
      }
      case 'message_start':
      case 'message_update':
      case 'message_end': {
        const { message, events } = this.messages.message(frame, at)
        if (!this.active && message?.role === 'custom') {
          placePiRpcIdleRows(events, this.delivery, this.deps)
          return
        }
        // An extension message sent once Pi settles starts no work, so the idle check stands.
        if (!this.settling || message?.role !== 'custom') {
          this.touch()
        }
        if (message && frame.type === 'message_end') {
          this.messageEnded(message)
        }
        this.deps.lane.apply(events)
        return
      }
      case 'tool_execution_start':
      case 'tool_execution_update':
      case 'tool_execution_end': {
        this.touch()
        const events = this.messages.tool(frame)
        this.deps.lane.apply(events)
        if (frame.type === 'tool_execution_end') {
          const parsed = piRpcToolEventSchema.safeParse(frame)
          const closed = events.find((event) => event.type === 'item.close')
          const body = closed?.type === 'item.close' ? closed.body : undefined
          if (parsed.success && parsed.data.isError !== true && body) {
            this.deps.onToolEnd?.({
              toolCallId: parsed.data.toolCallId,
              name: parsed.data.toolName,
              input: body.kind === 'tool-call' ? body.input : undefined,
              result: parsed.data.result,
              body
            })
          }
        }
        return
      }
      case 'extension_error':
        // Startup errors would add a row to every reopened chat, so show only those of a send.
        if (this.active || this.delivery.hasPendingAcknowledgement) {
          this.showRows([
            piRpcExtensionErrorNotice(this.active ?? this.turnId(this.turn + 1), frame)
          ])
        }
        return
      case 'turn_end':
        this.usage.refresh()
        break
      case 'agent_end':
        if (this.active && this.adopted === 'idle' && !this.deps.endedReplay) {
          this.commandCompleted()
        }
        break
      case 'agent_settled':
        this.commandCompleted()
        return
      case 'compaction_start':
      case 'auto_compaction_start':
        this.revision++
        this.deps.lane.apply(this.compaction.start())
        return
      case 'compaction_end':
      case 'auto_compaction_end':
        this.deps.lane.apply(this.compaction.end(frame))
        if (frame.willRetry === true) {
          this.failure.clear()
        }
        this.usage.refresh()
        if (this.settling) {
          this.idleCheck.schedule(this.revision)
        }
        return
      case 'auto_retry_start':
        this.touch()
        this.failure.clearTimestamp()
        this.deps.lane.apply([piRpcRetryActivity(frame)])
        return
      case 'auto_retry_end':
        this.deps.lane.apply([piRpcRetryActivity(frame)])
        this.failure.fromRetryEnd(frame, this.deps.replaying?.() === true)
        break
    }
  }

  /** Settlement rides on the small agent_settled; a skipped event still applies its head. */
  skipped(type: string, prefix: string): void {
    const { head, contentLost } = piRpcSkippedEvent(type, prefix)
    if (head) {
      this.receive(head)
    }
    if (contentLost && this.active && !this.ended) {
      this.deps.lane.apply([piRpcSkippedEventNotice(this.active)])
    }
  }

  /** Shows rows Pi sent outside its message stream. */
  showRows(rows: readonly ProviderTimelineEvent[]): void {
    if (!this.active) {
      return placePiRpcIdleRows(rows, this.delivery, this.deps)
    }
    this.deps.lane.apply(rows)
  }

  stop(): void {
    this.stopped = true
    this.deps.onInterrupt?.()
  }

  beginCommand(command: StructuredAgentSessionCommandRun): void {
    if (this.active) {
      throw new Error('Pi is still working')
    }
    this.deps.lane.beginCommand(command)
    this.markAdopted(command.turnId)
  }

  markAdopted(turnId: string, mode?: 'idle' | 'ended'): string {
    this.active = turnId
    this.failure.clear()
    this.stopped = false
    this.adopted = mode
    this.revision++
    return turnId
  }

  interruptAdopted(turn: string): void {
    if (!this.ended && this.active === turn && this.adopted === 'idle' && !this.settling) {
      this.finish(true)
    }
  }

  commandCompleted(): void {
    if (this.deps.endedReplay) {
      this.finish()
      return
    }
    this.settling = this.turnSettling = true
    this.idleCheck.schedule(this.revision)
  }

  commandRejected(): void {
    if (this.active) {
      this.deps.lane.forgetCommand(this.active)
    }
    this.active = undefined
    this.settling = false
    this.revision++
  }

  end(): void {
    this.ended = true
    this.revision++
    this.idleCheck.dispose()
    this.delivery.end()
    this.compaction.release()
  }

  private awaitingRunTrigger = false
  private turnId(turn: number): string {
    return `run:${this.deps.generation}:${turn}`
  }

  private open(at: number): void {
    if (this.active) {
      return
    }
    this.active = this.turnId(++this.turn)
    this.failure.clear()
    this.stopped = false
    this.deps.lane.apply([{ type: 'turn.open', turn: this.active, at }])
  }

  private finish(interruptedUnknown = false): void {
    if (!this.active) {
      this.settling = false
      return
    }
    this.deps.lane.apply(
      interruptedUnknown
        ? [{ type: 'turn.end', at: Date.now(), state: 'interrupted' }]
        : piTurnEndEvents(this.active, this.stopped, this.failure.current)
    )
    this.active = this.adopted = undefined
    this.failure.clear()
    this.settling = false
    this.messages.reset()
    this.deps.idle()
    this.deps.claimHistory?.()
  }

  private messageEnded(message: PiRpcMessage): void {
    if (message.role !== 'system') {
      // A run's first message is the prompt that started it; later user echoes consume queued inputs.
      if (message.role === 'user' && !this.awaitingRunTrigger) {
        this.delivery.consumeNext()
      }
      this.awaitingRunTrigger = false
    }
    if (message.role === 'assistant') {
      this.failure.fromAssistant(message, this.deps.accountDir, this.deps.replaying?.() === true)
    }
  }

  private touch(): void {
    this.revision++
    this.settling = false
  }
}
