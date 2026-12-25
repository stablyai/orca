import type { AcpContextObserver } from './acp-context-observer'
import { AcpHiddenContextReport } from '../turns/acp-hidden-context-report'
import {
  sameAgentSessionContextUsageFacts,
  type AgentSessionContextUsage,
  type AgentSessionContextUsed
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'

import type { AcpDialect, AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type { SessionUpdate, UsageUpdate } from '../generated/acp-protocol.generated'

export class AcpContextTimeline {
  readonly hidden = new AcpHiddenContextReport()
  loading = false
  private window?: { tokens: number; capturedAt: number }
  private replayed?: { usage: AgentSessionContextUsage; join: ProviderTimelineJoin }
  private lastEmitted?: { turn: string | undefined; usage: AgentSessionContextUsage }
  private responded = false
  private reportsUsed = false
  private observer?: AcpContextObserver
  private apply?: (events: ProviderTimelineEvent[]) => void
  private generation = 0
  private held?: { update: UsageUpdate; at: number; join: ProviderTimelineJoin }
  private deadline?: ReturnType<typeof setTimeout>

  observe(observer: AcpContextObserver, apply: (events: ProviderTimelineEvent[]) => void): void {
    this.disposeObserver()
    this.observer = observer
    this.apply = apply
  }

  disposeObserver(): void {
    this.release()
    this.cancelPending()
    this.observer = undefined
    this.apply = undefined
  }

  cancelPending(): void {
    this.generation++
    clearTimeout(this.deadline)
    this.held = undefined
    this.observer?.cancel()
  }

  cancelIfCompacted(
    events: ProviderTimelineEvent[] | undefined
  ): ProviderTimelineEvent[] | undefined {
    if (events?.some((event) => event.type === 'context.usage')) {
      this.cancelPending()
    }
    return events
  }

  usageUpdate(
    update: UsageUpdate,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    if (!this.observer) {
      return this.update(acpWindowUsage(update, at), join)
    }
    if (!this.observer.healthy) {
      return this.update(this.fallback(update, at), join)
    }
    const generation = ++this.generation
    clearTimeout(this.deadline)
    this.held = { update, at, join }
    this.deadline = setTimeout(() => this.release(), 1_200)
    this.deadline.unref()
    this.observer.request(update.used, at, (usage) => {
      if (this.generation !== generation) {
        return
      }
      if (!usage) {
        this.release()
        return
      }
      // A match may still upgrade a released estimate until another update or reset.
      this.held = undefined
      clearTimeout(this.deadline)
      this.apply?.(this.update(usage, join))
    })
    return []
  }

  private fallback(update: UsageUpdate, at: number): AgentSessionContextUsage {
    return {
      window: { tokens: this.observer?.windowTokens ?? update.size, capturedAt: at },
      used: acpUsedEstimate(update.used, at),
      lastRequest: { kind: 'unknown', capturedAt: at }
    }
  }

  private release(): void {
    const held = this.held
    this.held = undefined
    clearTimeout(this.deadline)
    if (held) {
      this.apply?.(this.update(this.fallback(held.update, held.at), held.join))
    }
  }

  beginLoad(hasPrompt = false): void {
    if (hasPrompt || this.loading) {
      throw new Error('ACP load overlaps a prompt or load')
    }
    this.loading = true
    this.replayed = undefined
  }

  finishLoad(): ProviderTimelineEvent[] {
    if (!this.loading) {
      return []
    }
    this.loading = false
    const replayed = this.replayed
    this.replayed = undefined
    this.lastEmitted = undefined
    return replayed ? this.update(replayed.usage, replayed.join) : []
  }

  clearEmitted(): void {
    this.lastEmitted = undefined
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

  /** The count some agents report with a prompt's result; it lands on the thread. */
  promptResult(
    meta: unknown,
    at: number,
    dialect: AcpDialect,
    thread: string
  ): ProviderTimelineEvent[] {
    const usage = dialect.promptUsage?.(meta, at)
    this.reportsUsed ||= usage?.used !== undefined
    return this.live(usage, dialect, { thread })
  }

  notification(
    extension: Pick<
      Extract<AcpDialectNotification, { disposition: 'map' }>,
      'usage' | 'responded' | 'billedUsed'
    >,
    dialect: AcpDialect,
    join: ProviderTimelineJoin,
    compacting: boolean
  ): ProviderTimelineEvent[] {
    const { usage } = extension
    this.responded ||= extension.responded === true
    this.reportsUsed ||= usage?.used !== undefined
    if (compacting && dialect.compactionUsageIsStale) {
      return this.update(windowUsage(usage), join)
    }
    const used = usage?.used ?? (this.reportsUsed ? undefined : extension.billedUsed)
    return this.live(used ? { ...usage, used } : usage, dialect, join)
  }

  private live(
    usage: AgentSessionContextUsage | undefined,
    dialect: AcpDialect,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    // Only the used count is a seed before the first response; window changes still apply.
    const seed = dialect.usageAwaitsResponse && !this.responded
    return this.update(seed ? windowUsage(usage) : usage, join)
  }

  update(
    usage: AgentSessionContextUsage | undefined,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    if (!usage) {
      return []
    }
    const validWindow = usage.window && usage.window.tokens > 0 ? usage.window : undefined
    this.window = validWindow ?? this.window
    const merged: AgentSessionContextUsage = {
      ...(usage.used ? { used: usage.used } : {}),
      ...(this.window ? { window: this.window } : {}),
      ...(usage.lastRequest ? { lastRequest: usage.lastRequest } : {})
    }
    if (!merged.used && !merged.window && !merged.lastRequest) {
      return []
    }
    if (
      this.lastEmitted &&
      this.lastEmitted.turn === join.turn &&
      sameAgentSessionContextUsageFacts(this.lastEmitted.usage, merged)
    ) {
      return []
    }
    this.lastEmitted = { turn: join.turn, usage: merged }
    return [{ type: 'context.usage', usage: merged, join }]
  }

  /** Retain only context-window information from replayed history. */
  history(
    update: SessionUpdate | undefined,
    usage: AgentSessionContextUsage | undefined,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    const windowUpdate =
      update?.sessionUpdate === 'usage_update' ? acpWindowUsage(update, at) : undefined
    const next = usage && windowUpdate ? { ...usage, ...windowUpdate } : (windowUpdate ?? usage)
    if (!next) {
      return []
    }
    const validWindow = next.window && next.window.tokens > 0 ? next.window : undefined
    this.window = validWindow ?? this.window
    // A replayed request is not the newest one, so its `lastRequest` is dropped. An observed session
    // voids it too, or the row's measured split would sit under the replayed count.
    const sanitized: AgentSessionContextUsage = {
      ...(next.used ? { used: next.used } : {}),
      ...(this.window ? { window: this.window } : {}),
      ...(next.used && this.observer ? { lastRequest: { kind: 'unknown', capturedAt: at } } : {})
    }
    if (!sanitized.used && !sanitized.window) {
      return []
    }
    if (this.loading) {
      // Coalesce replayed readings in memory so long session/load streams never overflow the sink or clobber live state on abort.
      this.replayed = {
        usage: {
          ...this.replayed?.usage,
          ...sanitized,
          ...(this.window ? { window: this.window } : {})
        },
        join
      }
      return []
    }
    if (sanitized.used?.kind === 'percentage' && !sanitized.window) {
      return []
    }
    return this.update(sanitized, join)
  }
}

export function acpWindowUsage(update: UsageUpdate, at: number): AgentSessionContextUsage {
  return {
    window: { tokens: update.size, capturedAt: at },
    used: acpUsedEstimate(update.used, at)
  }
}

export function acpUsedEstimate(tokens: number, at: number): AgentSessionContextUsed {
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

function windowUsage(
  usage: AgentSessionContextUsage | undefined
): AgentSessionContextUsage | undefined {
  return usage?.window ? { window: usage.window } : undefined
}
