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
  loading = false
  private window?: { tokens: number; capturedAt: number }
  private replayed?: { usage: AgentSessionContextUsage; join: ProviderTimelineJoin }
  private lastEmitted?: { turn: string | undefined; usage: AgentSessionContextUsage }
  private responded = false
  private reportsUsed = false

  constructor(
    private readonly dialect?: Pick<AcpDialect, 'normalizeContextWindow'>,
    private readonly currentModel?: () => string | undefined
  ) {}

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
    const normalized = usage.window ? this.normalizeWindow(usage.window) : undefined
    const validWindow = normalized && normalized.tokens > 0 ? normalized : undefined
    this.window = validWindow ?? this.window
    const merged: AgentSessionContextUsage = {
      ...(usage.used ? { used: usage.used } : {}),
      ...(this.window ? { window: this.window } : {})
    }
    if (!merged.used && !merged.window) {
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
    if (this.loading) {
      const coalescedWindow = validWindow ?? this.replayed?.usage.window ?? this.window
      const sanitized: AgentSessionContextUsage = {
        ...(next.used ? { used: next.used } : {}),
        ...(coalescedWindow ? { window: coalescedWindow } : {})
      }
      if (!sanitized.used && !sanitized.window) {
        return []
      }
      // Coalesce replayed readings in memory so long session/load streams never overflow the sink or clobber live state on abort.
      this.replayed = {
        usage: {
          ...this.replayed?.usage,
          ...sanitized,
          ...(coalescedWindow ? { window: coalescedWindow } : {})
        },
        join
      }
      return []
    }
    const normalizedWindow = validWindow ? this.normalizeWindow(validWindow) : undefined
    this.window = normalizedWindow && normalizedWindow.tokens > 0 ? normalizedWindow : this.window
    const sanitized: AgentSessionContextUsage = {
      ...(next.used ? { used: next.used } : {}),
      ...(this.window ? { window: this.window } : {})
    }
    if (!sanitized.used && !sanitized.window) {
      return []
    }
    if (sanitized.used?.kind === 'percentage' && !sanitized.window) {
      return []
    }
    return this.update(sanitized, join)
  }

  private normalizeWindow(window: { tokens: number; capturedAt: number }): {
    tokens: number
    capturedAt: number
  } {
    const normalize = this.dialect?.normalizeContextWindow
    if (!normalize) {
      return window
    }
    const tokens = normalize(window.tokens, this.currentModel?.())
    return tokens === window.tokens ? window : { ...window, tokens }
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
