import { BoundedMap } from '../../../shared/collections/bounded-map'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { acpPermissionContext, type AcpPermissionContext } from '../requests/acp-timeline-requests'
import { AcpItemOwnership } from './acp-item-ownership'
import { AcpToolTimeline } from './acp-tool-timeline'
import { AcpTurnMessages } from './acp-turn-messages'
import { AcpTurnStepBoundaries } from './acp-turn-step-boundaries'

export class AcpTimelineOwnership {
  private readonly items = new AcpItemOwnership()
  readonly tools: AcpToolTimeline
  readonly permissions = new BoundedMap<string, AcpPermissionContext>({ maxEntries: 128 })
  readonly messages: AcpTurnMessages
  readonly stepBoundaries: AcpTurnStepBoundaries
  private readonly dialect: AcpDialect
  private readonly asyncBackground = new BoundedMap<string, true>({ maxEntries: 512 })
  private readonly openForeground = new Map<string, string>()
  private lastTurnUpdate: { turn: string; at: number } | null = null
  disposed = false

  constructor(dialect: AcpDialect) {
    this.dialect = dialect
    this.tools = new AcpToolTimeline(this.items)
    this.messages = new AcpTurnMessages(this.items, dialect.structuredPlanTasks === true)
    this.stepBoundaries = new AcpTurnStepBoundaries(dialect)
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
    const { update } = input
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const { toolCallId, status } = update
      if (status === 'completed' || status === 'failed') {
        this.permissions.delete(toolCallId)
      } else {
        const prior =
          update.sessionUpdate === 'tool_call_update' ? this.permissions.get(toolCallId) : undefined
        this.permissions.set(toolCallId, acpPermissionContext(update, prior))
      }
    }
    const backgroundProgress = this.observeToolBackground(input.turn, input.update)
    if (input.turn !== undefined && !backgroundProgress) {
      this.lastTurnUpdate = { turn: input.turn, at: Date.now() }
    }
    const numbered = this.dialect.injectedPromptIdentity === true || input.numbersMessages
    const events = this.stepBoundaries.events({
      turn: input.turn,
      update: input.update,
      isProviderRetry: this.dialect.providerRetry?.(input.update) !== undefined,
      numbered,
      messages: this.messages,
      running: input.running,
      join: input.join
    })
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

  /** Remaining ms to wait while the turn has a foreground tool call or a recent foreground session/update. */
  liveWorkWaitMs(turn: string | undefined, windowMs: number, at = Date.now()): number {
    if (!turn) {
      return 0
    }
    if (this.hasRunningForegroundTool(turn)) {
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

  private hasRunningForegroundTool(turn: string): boolean {
    if (!this.dialect.toolBackgroundState) {
      return this.tools.running(turn)
    }
    for (const [callId, openTurn] of this.openForeground) {
      if (openTurn === turn && !this.tools.backgrounds(callId)) {
        return true
      }
    }
    return false
  }

  private observeToolBackground(turn: string | undefined, update: SessionUpdate): boolean {
    if (
      !this.dialect.toolBackgroundState ||
      (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update')
    ) {
      return false
    }
    const callId = update.toolCallId
    const terminal = update.status === 'completed' || update.status === 'failed'
    const retain = turn !== undefined && this.items.isLive(turn)
    const bgState = this.dialect.toolBackgroundState(update)
    const isOpenForeground = turn !== undefined && this.openForeground.get(callId) === turn
    if (
      bgState === 'running' &&
      retain &&
      update.status !== 'failed' &&
      // Only flag once the call has returned, or on cut-replay updates with no open foreground call.
      (update.status === 'completed' ||
        this.asyncBackground.has(callId) ||
        (update.sessionUpdate === 'tool_call_update' && !isOpenForeground))
    ) {
      this.asyncBackground.set(callId, true)
    } else if (bgState === 'settled' || terminal || !retain) {
      this.asyncBackground.delete(callId)
    }
    if (!terminal && retain && bgState !== 'settled' && !this.asyncBackground.has(callId)) {
      this.openForeground.set(callId, turn)
    } else {
      this.openForeground.delete(callId)
    }
    return (
      update.sessionUpdate === 'tool_call_update' && !terminal && this.asyncBackground.has(callId)
    )
  }

  end(turn: string): void {
    if (this.lastTurnUpdate?.turn === turn) {
      this.lastTurnUpdate = null
    }
    if (this.asyncBackground.size > 0 || this.permissions.size > 0) {
      for (const key of this.items.keys(turn)) {
        if (key.startsWith('tool:')) {
          this.asyncBackground.delete(key.slice(5))
          this.permissions.delete(key.slice(5))
        }
      }
    }
    if (this.openForeground.size > 0) {
      for (const [callId, openTurn] of this.openForeground) {
        if (openTurn === turn) {
          this.openForeground.delete(callId)
        }
      }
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
    this.lastTurnUpdate = null
    this.asyncBackground.clear()
    this.permissions.clear()
    this.openForeground.clear()
    this.tools.dispose()
    this.messages.dispose()
    this.stepBoundaries.dispose()
    this.items.dispose()
  }
}
