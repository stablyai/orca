import { AcpHiddenContextReport } from '../turns/acp-hidden-context-report'
import {
  sameAgentSessionContextUsageFacts,
  type AgentSessionContextUsage,
  type AgentSessionContextUsed,
  type AgentSessionLiveSpend
} from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'

import type { AcpDialect, AcpDialectNotification } from '../acp-dialects/acp-dialect'
import type {
  PromptResponse,
  SessionUpdate,
  UsageUpdate
} from '../generated/acp-protocol.generated'
import {
  acpUsedFromPromptUsage,
  mergeAcpPromptResponseSpend,
  mergeAcpUsageUpdateSpend
} from './acp-session-spend'

export class AcpContextTimeline {
  readonly hidden = new AcpHiddenContextReport()
  loading = false
  private window?: { tokens: number; capturedAt: number }
  private spend?: AgentSessionLiveSpend
  private missingBaseline = false
  private spendGap = false
  private replayed?: { usage: AgentSessionContextUsage; join: ProviderTimelineJoin }
  private lastEmitted?: { turn: string | undefined; usage: AgentSessionContextUsage }
  private responded = false
  private reportsUsed = false
  private liveRequestsInPrompt = 0
  private endedTurnHadLiveRequests = false
  private handoffPending = false

  constructor(private readonly workingWindow?: (reported: number) => number) {}

  // A failed read (null) must not replace journal totals with partial post-resume counts.
  restoreSpend(spend: AgentSessionLiveSpend | undefined | null): void {
    this.missingBaseline = spend === null
    this.spendGap = false
    this.spend = spend ?? undefined
  }

  beginPrompt(): void {
    this.liveRequestsInPrompt = 0
    this.endedTurnHadLiveRequests = false
  }

  beginLoad(hasPrompt = false): void {
    if (hasPrompt || this.loading) {
      throw new Error('ACP load overlaps a prompt or load')
    }
    this.loading = true
    this.replayed = undefined
    this.liveRequestsInPrompt = 0
    this.endedTurnHadLiveRequests = false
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
    // Snapshot whether the closing turn already counted live usage updates, then reset for the next turn.
    this.endedTurnHadLiveRequests = this.liveRequestsInPrompt > 0
    this.liveRequestsInPrompt = 0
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

  /** Live per-step `usage_update` during a prompt/tool loop; updates running spend and request count. */
  usageUpdate(
    update: UsageUpdate,
    at: number,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    this.liveRequestsInPrompt += 1
    this.spend = mergeAcpUsageUpdateSpend(this.spend, update, at, true)
    return this.update({ ...acpWindowUsage(update, at), sessionSpend: this.spend }, join)
  }

  /** The count some agents report with a prompt's result; it lands on the thread. */
  promptResult(
    response: Pick<PromptResponse, '_meta' | 'usage'>,
    at: number,
    dialect: AcpDialect,
    thread: string
  ): ProviderTimelineEvent[] {
    const responseUsage = response.usage
    const dialectUsage = dialect.promptUsage?.(response._meta, at)
    const fallbackUsed =
      !dialectUsage?.used && responseUsage ? acpUsedFromPromptUsage(responseUsage, at) : undefined
    const countPromptRequest = this.liveRequestsInPrompt === 0 && !this.endedTurnHadLiveRequests
    const nextSpend = responseUsage
      ? mergeAcpPromptResponseSpend(this.spend, responseUsage, at, countPromptRequest)
      : undefined
    if (nextSpend) {
      this.spend = nextSpend
    }
    this.liveRequestsInPrompt = 0
    this.endedTurnHadLiveRequests = false
    const usage: AgentSessionContextUsage | undefined =
      dialectUsage || fallbackUsed || nextSpend
        ? {
            ...dialectUsage,
            ...(fallbackUsed ? { used: fallbackUsed } : {}),
            ...(nextSpend ? { sessionSpend: nextSpend } : {})
          }
        : undefined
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
    if (usage.sessionSpend) {
      this.spend = usage.sessionSpend
    }
    // Replay alone does not create a gap. Mark the first unaccounted live request.
    this.spendGap ||= this.missingBaseline && (this.spend?.requestCount ?? 0) > 0
    const merged: AgentSessionContextUsage = {
      ...(this.spendGap ? { sessionSpendGap: true } : {}),
      ...(usage.used ? { used: usage.used } : {}),
      ...(window ? { window } : {}),
      ...(!this.missingBaseline && this.spend ? { sessionSpend: this.spend } : {})
    }
    if (!merged.used && !merged.window && !merged.sessionSpend && !merged.sessionSpendGap) {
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
      update?.sessionUpdate === 'usage_update'
        ? {
            ...acpWindowUsage(update, at),
            sessionSpend: mergeAcpUsageUpdateSpend(this.spend, update, at, false)
          }
        : undefined
    const next = usage && windowUpdate ? { ...usage, ...windowUpdate } : (windowUpdate ?? usage)
    if (!next) {
      return []
    }
    const validWindow = next.window && next.window.tokens > 0 ? next.window : undefined
    this.window = validWindow ?? this.window
    if (next.sessionSpend) {
      this.spend = next.sessionSpend
    }
    const sanitized: AgentSessionContextUsage = {
      ...(next.used ? { used: next.used } : {}),
      ...(this.window ? { window: this.window } : {}),
      ...(!this.missingBaseline && this.spend ? { sessionSpend: this.spend } : {})
    }
    if (!sanitized.used && !sanitized.window && !sanitized.sessionSpend) {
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
  if (!usage?.window && !usage?.sessionSpend) {
    return undefined
  }
  return { window: usage.window, sessionSpend: usage.sessionSpend }
}
