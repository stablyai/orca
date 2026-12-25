import { z } from 'zod'
import {
  contextUsageReset,
  type AgentSessionContextLastRequest,
  type AgentSessionContextUsed
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcUsageSchema } from './rpc-protocol'
import type { PiRpcModel } from './options/rpc-model-schema'

const statsSchema = lazyZodSchema(() =>
  z.object({
    contextUsage: z
      .object({
        tokens: z.number().nonnegative().nullable().optional(),
        contextWindow: z.number().positive(),
        percent: z.number().nullable().optional()
      })
      .optional()
  })
)

export class PiRpcContextUsage {
  private model?: PiRpcModel
  private compactedTokens?: number
  private lastRequest?: AgentSessionContextLastRequest
  private sawCache = false

  constructor(
    private readonly hooks?: {
      onModelInForce?: (model: PiRpcModel | undefined) => void
      onUsageObserved?: (usedTokens: number, activeTurnId: string | undefined) => void
    },
    private readonly activeTurn?: () => string | undefined
  ) {}

  private reset(): void {
    this.compactedTokens = undefined
    this.lastRequest = undefined
    this.sawCache = false
  }

  compacting(): ProviderTimelineEvent[] {
    this.reset()
    return [{ type: 'context.usage', usage: contextUsageReset(Date.now()) }]
  }

  compacted(result: unknown): void {
    const parsed = z.object({ estimatedTokensAfter: z.number().nonnegative() }).safeParse(result)
    this.compactedTokens = parsed.success ? parsed.data.estimatedTokensAfter : undefined
  }

  /** A first sighting is no switch, yet its usage is read back: a replacement Pi starts fresh. */
  setModel(
    model: PiRpcModel | undefined,
    at: number
  ): { readBack: boolean; events: ProviderTimelineEvent[] } {
    const readBack = model?.id !== this.model?.id || model?.provider !== this.model?.provider
    const switched = readBack && this.model !== undefined
    if (switched) {
      this.reset()
    }
    this.model = model
    this.hooks?.onModelInForce?.(model)
    const events: ProviderTimelineEvent[] = []
    const window =
      model?.contextWindow && model.contextWindow > 0
        ? { tokens: model.contextWindow, capturedAt: at }
        : undefined
    if (window || switched) {
      events.push({
        type: 'context.usage',
        usage: {
          ...(window ? { window } : {}),
          ...(switched ? contextUsageReset(at) : {})
        }
      })
    }
    return { readBack, events }
  }

  live(value: unknown, at: number): ProviderTimelineEvent[] {
    const usage = piRpcUsageSchema.safeParse(value)
    if (!usage.success || Object.values(usage.data).every((tokens) => tokens === 0)) {
      return []
    }
    this.compactedTokens = undefined
    const { input, output, cacheWrite, cacheRead } = usage.data
    // Pi also sends zeros when a provider omits both cache counters.
    this.sawCache ||= cacheRead + cacheWrite > 0
    const freshInputTokens = input + cacheWrite
    this.lastRequest =
      this.sawCache && freshInputTokens + cacheRead > 0
        ? { kind: 'measured', cacheReadTokens: cacheRead, freshInputTokens, capturedAt: at }
        : { kind: 'unknown', capturedAt: at }
    this.hooks?.onUsageObserved?.(freshInputTokens + cacheRead + output, this.activeTurn?.())
    return [
      {
        type: 'context.usage',
        usage: {
          lastRequest: this.lastRequest,
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: input,
              outputTokens: output,
              cacheCreationInputTokens: cacheWrite,
              cacheReadInputTokens: cacheRead
            },
            capturedAt: at
          }
        }
      }
    ]
  }

  stats(value: unknown, at: number): ProviderTimelineEvent[] {
    const parsed = statsSchema.safeParse(value)
    const context = parsed.success ? parsed.data.contextUsage : undefined
    if (!context) {
      return []
    }
    if (context.tokens != null) {
      this.hooks?.onUsageObserved?.(context.tokens, this.activeTurn?.())
    } else {
      this.lastRequest = undefined
    }
    const used: AgentSessionContextUsed | undefined =
      context.tokens != null
        ? {
            kind: 'report',
            model: this.model ? `${this.model.provider}/${this.model.id}` : 'unknown',
            usedTokens: context.tokens,
            windowTokens: context.contextWindow,
            percentage: context.percent ?? (context.tokens / context.contextWindow) * 100,
            categories: [],
            capturedAt: at
          }
        : this.compactedTokens === undefined
          ? undefined
          : {
              kind: 'estimate',
              usage: {
                inputTokens: this.compactedTokens,
                outputTokens: 0,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0
              },
              capturedAt: at
            }
    return [
      {
        type: 'context.usage',
        usage: {
          window: { tokens: context.contextWindow, capturedAt: at },
          ...(used
            ? { used, lastRequest: this.lastRequest ?? { kind: 'unknown', capturedAt: at } }
            : contextUsageReset(at))
        }
      }
    ]
  }
}
