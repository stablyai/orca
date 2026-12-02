import type {
  AgentSessionContextUsage,
  AgentSessionContextUsed
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'

import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate, UsageUpdate } from '../generated/acp-protocol.generated'
import { BoundedMap } from '../../../shared/collections/bounded-map'

export class AcpContextTimeline {
  private window?: { tokens: number; capturedAt: number; model?: string }
  /** The model of the turn in flight; that turn's frames belong to it, not to the next pick. */
  model?: string
  /** The model each turn ran on; a late frame of an earlier turn keeps that turn's model. */
  private readonly modelByTurn = new BoundedMap<string, string>({ maxEntries: 128 })
  /** The turns that produced content; a frame of a turn that produced none yet is late. */
  private readonly started = new BoundedMap<string, true>({ maxEntries: 128 })

  /** The model the next turn runs on; a later pick does not move the frames of this turn. */
  setModel(model: string | undefined): void {
    this.model = model
  }

  /** A turn starts here; the first turn to start owns the model it ran on. */
  startTurn(turn: string, model: string | undefined): void {
    this.started.set(turn, true)
    if (model && !this.modelByTurn.has(turn)) {
      this.modelByTurn.set(turn, model)
    }
  }

  /** Whether the turn produced content of its own. */
  hasStarted(turn: string): boolean {
    return this.started.has(turn)
  }

  /** The model of the turn a frame belongs to; a frame of no turn keeps the current one. */
  modelForTurn(turn: string | undefined): string | undefined {
    return turn ? this.modelByTurn.get(turn) : undefined
  }

  /** The model a frame may claim: a turn that produced content owns its model, and a frame of a
   *  turn that produced none yet is late, so it names no model rather than the next pick's. */
  modelForFrame(turn: string | undefined): string | undefined {
    if (turn === undefined) {
      return this.model
    }
    return this.started.has(turn) ? (this.modelForTurn(turn) ?? this.model) : undefined
  }

  models(
    models: unknown,
    at: number,
    dialect: AcpDialect,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    const tokens = dialect.contextWindow?.(models)
    return tokens === undefined ? [] : this.update({ window: { tokens, capturedAt: at } }, join)
  }

  update(
    usage: AgentSessionContextUsage,
    join: ProviderTimelineJoin,
    model = this.model
  ): ProviderTimelineEvent[] {
    const window = usage.window ? { ...usage.window, ...(model ? { model } : {}) } : this.window
    this.window = window
    // The occupancy is measured under the window its own report names, never a later one.
    const used = usage.used ? stampContextUsed(usage.used, model, usage.window?.tokens) : undefined
    return [
      {
        type: 'context.usage',
        usage: { ...usage, ...(used ? { used } : {}), ...(window ? { window } : {}) },
        join
      }
    ]
  }

  /** Retain only context-window information from replayed history. */
  history(
    update: SessionUpdate | undefined,
    usage: AgentSessionContextUsage | undefined,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    const events = usage ? this.update(usage, join) : []
    if (update?.sessionUpdate === 'usage_update') {
      events.push({ type: 'context.usage', usage: acpWindowUsage(update, at), join })
    }
    return events
  }
}

export function acpWindowUsage(
  update: UsageUpdate,
  at: number,
  model?: string
): AgentSessionContextUsage {
  return {
    window: { tokens: update.size, capturedAt: at, ...(model ? { model } : {}) },
    // The occupancy is measured under the window this report names, never under a later one.
    used: {
      ...acpUsedEstimate(update.used, at),
      windowTokens: update.size,
      ...(model ? { model } : {})
    }
  }
}

function stampContextUsed(
  used: AgentSessionContextUsed,
  model: string | undefined,
  windowTokens: number | undefined
): AgentSessionContextUsed {
  if (used.kind !== 'estimate') {
    return used
  }
  return {
    ...used,
    ...(model ? { model } : {}),
    ...(used.windowTokens === undefined && windowTokens !== undefined ? { windowTokens } : {})
  }
}

export function acpUsedEstimate(
  tokens: number,
  at: number
): Extract<AgentSessionContextUsed, { kind: 'estimate' }> {
  return {
    kind: 'estimate',
    capturedAt: at,
    usage: {
      inputTokens: tokens,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 0
    }
  }
}
