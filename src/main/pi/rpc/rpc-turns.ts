import type { AgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { PiRpcCompaction } from './rpc-compaction'
import { PiRpcContextUsage } from './rpc-context-usage'
import { PiRpcMessages, piRpcSkippedEventNotice } from './rpc-messages'
import { PiRpcPromptDelivery, piRpcFailureFact } from './prompts/rpc-prompt-delivery'
import { PiRpcIdleCheck } from './rpc-idle-check'
import { piRpcRetryActivity } from './rpc-retry-activity'
import { piRpcMessageSchema, piRpcSkippedEvent } from './rpc-protocol'
import type { PiRpcTurnDeps } from './rpc-turn-deps'
import { PiRpcUsageRefresh } from './rpc-usage-refresh'

/** Prompt replies can be idless and arrive after dialogs; they have no elapsed-time deadline. */
export class PiRpcTurns {
  readonly context = new PiRpcContextUsage()
  private readonly messages: PiRpcMessages
  private readonly delivery: PiRpcPromptDelivery
  private readonly idleCheck: PiRpcIdleCheck
  private revision = 0
  private turn = 0
  private active?: string
  private settling = false
  readonly compaction = new PiRpcCompaction(this.context)
  private readonly usage = new PiRpcUsageRefresh(
    () => this.deps.request('get_session_stats'),
    (value) => !this.ended && this.deps.lane.apply(this.context.stats(value, Date.now())),
    (error) => this.deps.diagnostic?.(error)
  )
  private stopped = false
  private ended = false
  private failure?: AgentSessionFailureFact
  private opening = false

  constructor(private readonly deps: PiRpcTurnDeps) {
    this.messages = new PiRpcMessages(
      deps.messageScope ?? deps.generation,
      this.context,
      deps.replays === true
    )
    this.idleCheck = new PiRpcIdleCheck({
      request: () => deps.request('get_state'),
      prepareObservation: deps.prepareStateObservation,
      current: (revision) =>
        !this.ended && this.settling && !this.compaction.running && revision === this.revision,
      settled: (state) => {
        this.deps.lane.apply(this.context.setModel(state.model ?? undefined, Date.now()))
        this.finish()
      },
      failed: deps.failed
    })
    this.delivery = new PiRpcPromptDelivery({
      send: (frame) =>
        deps.send({ ...frame, streamingBehavior: this.working ? 'steer' : 'followUp' }),
      ...(deps.replyScope === undefined ? {} : { replyScope: deps.replyScope }),
      ...(deps.replayed ? { replayed: deps.replayed } : {}),
      settled: deps.settled,
      failed: deps.failed,
      accepted: (id, at) => {
        deps.accepting?.(id, this.opening)
        this.open(at)
        this.deps.lane.apply([{ type: 'input.accepted', clientMessageId: id, requestedAt: at }])
      },
      commandOnly: () => {
        this.awaitingRunTrigger = false
        this.commandCompleted()
      },
      rejectedAfterAcceptance: (fact) => {
        this.failure = fact
      },
      beforeWrite: () => this.touch(),
      refused: () => {
        if (this.active) {
          this.settling = true
          this.probe()
        }
      }
    })
  }

  get holdsDispatch(): boolean {
    return this.delivery.holdsDispatch
  }
  get working(): boolean {
    return this.active !== undefined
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
          this.delivery.reply(frame)
        }
        return
      case 'agent_start': {
        // A run Pi starts while idle (an extension wake) opens with its own prompt.
        const idle = !this.active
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
        this.touch()
        const message = piRpcMessageSchema.safeParse(frame.message)
        if (message.success && frame.type === 'message_end') {
          const { role } = message.data
          if (role !== 'system') {
            // A run's first message is the prompt that started it; later user echoes consume queued inputs.
            if (role === 'user' && !this.awaitingRunTrigger) {
              this.delivery.consumeNext()
            }
            this.awaitingRunTrigger = false
          }
          if (role === 'assistant') {
            this.failure =
              message.data.stopReason === 'error'
                ? piRpcFailureFact(
                    message.data.errorMessage || 'Pi request failed',
                    'providerResponseFailed'
                  )
                : undefined
          }
        }
        this.deps.lane.apply(this.messages.message(frame, at))
        return
      }
      case 'tool_execution_start':
      case 'tool_execution_update':
      case 'tool_execution_end':
        this.touch()
        this.deps.lane.apply(this.messages.tool(frame))
        return
      case 'turn_end':
        this.usage.refresh()
        break
      case 'agent_end':
        // This can precede automatic retry or detached compaction.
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
        this.deps.lane.apply(this.compaction.end(frame.result))
        if (frame.willRetry === true) {
          this.failure = undefined
        }
        this.usage.refresh()
        if (this.settling) {
          this.probe()
        }
        return
      case 'auto_retry_start':
        this.touch()
        this.deps.lane.apply([piRpcRetryActivity(frame)])
        return
      case 'auto_retry_end':
        this.deps.lane.apply([piRpcRetryActivity(frame)])
        this.failure =
          frame.success === true
            ? undefined
            : piRpcFailureFact(
                (typeof frame.finalError === 'string' && frame.finalError) ||
                  'Pi auto-retry failed',
                'providerResponseFailed'
              )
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

  stop(): void {
    this.stopped = true
  }

  beginCommand(command: StructuredAgentSessionCommandRun): void {
    if (this.active) {
      throw new Error('Pi is still working')
    }
    this.deps.lane.beginCommand(command)
    this.active = command.turnId
    this.failure = undefined
    this.stopped = false
    this.revision++
  }

  /** A kept agent's: prompts an earlier app sent that Pi still held when this app attached. */
  heldEarlierPrompts(count: number): void {
    this.delivery.heldEarlier(count)
  }

  /** A kept agent's latest assistant message start, from before its replay. */
  keptMessageStart(frame: unknown): void {
    this.messages.keptStart(frame)
  }

  /** A run an earlier app left open, kept running under the daemon: its replay carries it on. */
  adopt(turn: string, at: number): void {
    if (!this.active && !this.ended) {
      this.open(at, turn)
    }
  }

  commandCompleted(): void {
    this.settling = true
    this.probe()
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
  private open(at: number, adopted?: string): void {
    if (this.active) {
      return
    }
    this.active = adopted ?? `run:${this.deps.generation}:${++this.turn}`
    this.failure = undefined
    this.stopped = false
    this.deps.lane.apply([{ type: 'turn.open', turn: this.active, at }])
  }

  private probe(): void {
    this.idleCheck.schedule(this.revision)
  }

  private finish(): void {
    if (!this.active) {
      this.settling = false
      return
    }
    const outcome = this.stopped ? 'cancellation' : this.failure ? 'failure' : 'success'
    const events: ProviderTimelineEvent[] = []
    if (outcome === 'failure' && this.failure) {
      events.push({
        type: 'item.close',
        item: `error:${this.active}`,
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(this.failure, { agentName: 'Pi', surface: 'row' })
        }
      })
    }
    events.push({
      type: 'turn.end',
      at: Date.now(),
      state: this.stopped ? 'interrupted' : 'completed',
      outcome
    })
    this.deps.lane.apply(events)
    this.active = undefined
    this.settling = false
    this.messages.reset()
    this.deps.idle()
    this.deps.turnEnded?.()
  }

  private touch(): void {
    this.revision++
    this.settling = false
  }
}
