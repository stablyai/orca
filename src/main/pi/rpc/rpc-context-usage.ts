import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcUsageSchema } from './rpc-protocol'
import type { PiRpcModel } from './options/rpc-model-schema'
import { extractPiStatsCost } from './rpc-session-metrics'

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
  private sessionStartedAt?: number

  hasSessionStartedAt(): boolean {
    return this.sessionStartedAt !== undefined
  }

  setSessionStartedAt(at: number): void {
    if (
      Number.isFinite(at) &&
      (this.sessionStartedAt === undefined || at < this.sessionStartedAt)
    ) {
      this.sessionStartedAt = at
    }
  }

  constructor(
    private readonly hooks?: {
      onModelInForce?: (model: PiRpcModel | undefined) => void
      onUsageObserved?: (usedTokens: number, activeTurnId: string | undefined) => void
    },
    private readonly activeTurn?: () => string | undefined
  ) {}

  compacting(): ProviderTimelineEvent[] {
    this.compactedTokens = undefined
    return [{ type: 'context.usage', usage: { used: { kind: 'unknown', capturedAt: Date.now() } } }]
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
    this.model = model
    this.hooks?.onModelInForce?.(model)
    const events: ProviderTimelineEvent[] =
      model?.contextWindow && model.contextWindow > 0
        ? [
            {
              type: 'context.usage',
              usage: {
                window: { tokens: model.contextWindow, capturedAt: at },
                ...(switched ? { used: { kind: 'unknown' as const, capturedAt: at } } : {})
              }
            }
          ]
        : []
    return { readBack, events }
  }

  live(value: unknown, at: number): ProviderTimelineEvent[] {
    const usage = piRpcUsageSchema.safeParse(value)
    if (!usage.success || Object.values(usage.data).every((tokens) => tokens === 0)) {
      return []
    }
    this.compactedTokens = undefined
    this.hooks?.onUsageObserved?.(
      usage.data.input + usage.data.output + usage.data.cacheRead + usage.data.cacheWrite,
      this.activeTurn?.()
    )
    return [
      {
        type: 'context.usage',
        usage: {
          used: {
            kind: 'estimate',
            usage: {
              inputTokens: usage.data.input,
              outputTokens: usage.data.output,
              cacheCreationInputTokens: usage.data.cacheWrite,
              cacheReadInputTokens: usage.data.cacheRead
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
    const sessionCost = extractPiStatsCost(value, at)
    const sessionStartedAt = this.sessionStartedAt
    if (!context) {
      if (sessionCost || sessionStartedAt !== undefined) {
        return [
          {
            type: 'context.usage',
            usage: {
              ...(sessionCost ? { sessionCost } : {}),
              ...(sessionStartedAt !== undefined ? { sessionStartedAt } : {})
            }
          }
        ]
      }
      return []
    }
    if (context.tokens != null) {
      this.hooks?.onUsageObserved?.(context.tokens, this.activeTurn?.())
    }
    return [
      {
        type: 'context.usage',
        usage: {
          window: { tokens: context.contextWindow, capturedAt: at },
          ...(sessionCost ? { sessionCost } : {}),
          ...(sessionStartedAt !== undefined ? { sessionStartedAt } : {}),
          used:
            context.tokens == null
              ? this.compactedTokens === undefined
                ? { kind: 'unknown', capturedAt: at }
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
              : {
                  kind: 'report',
                  model: this.model ? `${this.model.provider}/${this.model.id}` : 'unknown',
                  usedTokens: context.tokens,
                  windowTokens: context.contextWindow,
                  percentage: context.percent ?? (context.tokens / context.contextWindow) * 100,
                  categories: [],
                  capturedAt: at
                }
        }
      }
    ]
  }
}
