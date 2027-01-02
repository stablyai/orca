import { AcpHiddenContextReport } from '../turns/acp-hidden-context-report'
import {
  sameAgentSessionContextUsageFacts,
  type AgentSessionContextUsage,
  type AgentSessionContextUsed
} from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'

import type { AcpDialect, AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type { SessionUpdate, UsageUpdate } from '../generated/acp-protocol.generated'
import { recordBilledChatResponseUsage } from '../../usage/agent-window/chat-response-usage-ledger'

export class AcpContextTimeline {
  readonly hidden = new AcpHiddenContextReport()
  loading = false
  private window?: { tokens: number; capturedAt: number }
  private replayed?: { usage: AgentSessionContextUsage; join: ProviderTimelineJoin }
  private lastEmitted?: { turn: string | undefined; usage: AgentSessionContextUsage }
  private responded = false
  private reportsUsed = false
  private handoffPending = false

  constructor(private readonly workingWindow?: (reported: number) => number) {}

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

  awaitHandoffUsage(): void {
    this.handoffPending = !this.lastEmitted?.usage.used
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

  /** Adds a response's billed tokens to the thread's run and Dispatch usage. */
  billed(join: ProviderTimelineJoin, at: number, used: AgentSessionContextUsed | undefined): void {
    recordBilledChatResponseUsage(join.thread, at, used)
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
    // A handoff carries text, not the previous agent's occupancy. Write on the new turn only.
    if (this.handoffPending && !usage?.used) {
      return this.update({ ...usage, used: { kind: 'unknown', capturedAt: at } }, { thread })
    }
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
    if (usage.used) {
      this.handoffPending = false
    }
    const validWindow = usage.window && usage.window.tokens > 0 ? usage.window : undefined
    this.window = validWindow ?? this.window
    const window = this.window && {
      ...this.window,
      tokens: this.workingWindow?.(this.window.tokens) ?? this.window.tokens
    }
    const merged: AgentSessionContextUsage = {
      ...(usage.used ? { used: usage.used } : {}),
      ...(window ? { window } : {})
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
    this.window = validWindow ?? this.window
    const sanitized: AgentSessionContextUsage = {
      ...(next.used ? { used: next.used } : {}),
      ...(this.window ? { window: this.window } : {})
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
