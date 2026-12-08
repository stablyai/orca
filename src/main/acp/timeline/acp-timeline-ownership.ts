import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { AcpItemOwnership } from './acp-item-ownership'
import { AcpToolTimeline } from './acp-tool-timeline'
import { AcpTurnMessages } from './acp-turn-messages'
import { AcpTurnStepBoundaries } from './acp-turn-step-boundaries'

export class AcpTimelineOwnership {
  private readonly items = new AcpItemOwnership()
  readonly tools: AcpToolTimeline
  readonly messages: AcpTurnMessages
  readonly stepBoundaries: AcpTurnStepBoundaries
  private readonly dialect: AcpDialect
  private lastTurnUpdate: { turn: string; at: number } | null = null
  private streamingStepEnded: (() => void) | undefined
  disposed = false

  constructor(dialect: AcpDialect) {
    this.dialect = dialect
    this.tools = new AcpToolTimeline(this.items)
    this.messages = new AcpTurnMessages(this.items, dialect.structuredPlanTasks === true)
    this.stepBoundaries = new AcpTurnStepBoundaries(dialect.usageEndsModelStep === true)
  }

  operation(): { settled: (turn: string) => boolean; open: (turn: string) => void } {
    const settled = (turn: string): boolean => this.items.settled(turn)
    return {
      settled,
      open: (turn) => {
        if (!this.disposed && !settled(turn)) {
          this.items.open(turn)
        }
      }
    }
  }

  /** Advance step boundaries and message numbering for a standard `session/update`. */
  prepareUpdate(input: {
    turn: string | undefined
    update: SessionUpdate
    running: string | undefined
    join: ProviderTimelineJoin
    numbersMessages: boolean
  }): { messageKey: string | undefined; events: ProviderTimelineEvent[] } {
    if (input.turn !== undefined) {
      this.lastTurnUpdate = { turn: input.turn, at: Date.now() }
    }
    const numbered = this.dialect.injectedPromptIdentity === true || input.numbersMessages
    const streaming = input.turn !== undefined && this.stepBoundaries.streaming(input.turn)
    const events = this.stepBoundaries.events({
      turn: input.turn,
      update: input.update,
      isProviderRetry: this.dialect.providerRetry?.(input.update) !== undefined,
      numbered,
      messages: this.messages,
      running: input.running,
      join: input.join
    })
    if (streaming && input.turn !== undefined && !this.stepBoundaries.streaming(input.turn)) {
      // Synchronous: the next frame of the same read may already start another step.
      const ended = this.streamingStepEnded
      this.streamingStepEnded = undefined
      ended?.()
    }
    const messageKey = numbered
      ? this.messages.key(input.turn, input.update, input.running)
      : undefined
    // A relayed chat's finished message leaves the text streams, as an unnumbered one would.
    const ended = this.messages.takeEnded()
    if (ended && input.numbersMessages) {
      events.push({ type: 'text.close', item: { id: ended }, join: input.join })
    }
    return { messageKey, events }
  }

  /** Remaining ms to wait while the turn has an open tool call or a recent session/update. */
  liveWorkWaitMs(turn: string | undefined, windowMs: number, at = Date.now()): number {
    if (!turn) {
      return 0
    }
    if (this.tools.running(turn)) {
      return windowMs
    }
    if (this.lastTurnUpdate?.turn === turn) {
      const remaining = this.lastTurnUpdate.at + windowMs - at
      if (remaining > 0) {
        return remaining
      }
    }
    return 0
  }

  /** Remaining ms to hold a concurrent prompt while the turn's model step still streams: the
   *  agent splits a reply a prompt overlaps mid-stream. `ended` runs once when that step ends;
   *  `capMs` of silence bounds a step that never reports usage. */
  streamingStepWaitMs(turn: string, capMs: number, ended: () => void, at = Date.now()): number {
    if (!this.stepBoundaries.streaming(turn) || this.lastTurnUpdate?.turn !== turn) {
      return 0
    }
    this.streamingStepEnded = ended
    return Math.max(0, this.lastTurnUpdate.at + capMs - at)
  }

  end(turn: string): void {
    if (this.lastTurnUpdate?.turn === turn) {
      this.lastTurnUpdate = null
    }
    this.tools.end(turn)
    this.messages.end(turn)
    this.stepBoundaries.end(turn)
    this.items.end(turn)
  }

  publication(): (() => void) | undefined {
    return this.items.publication()
  }

  dispose(): void {
    this.disposed = true
    this.streamingStepEnded = undefined
    this.lastTurnUpdate = null
    this.tools.dispose()
    this.messages.dispose()
    this.stepBoundaries.dispose()
    this.items.dispose()
  }
}
