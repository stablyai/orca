import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'

const report = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    _meta: z.object({ isReplay: z.boolean().optional() }).optional(),
    update: z.object({
      turn: z.number().int().nonnegative(),
      kind: z.enum(['start', 'sample', 'clear', 'end']),
      at: z.number().int().positive().optional(),
      count: z.number().positive().optional(),
      output: z.number().int().nonnegative().optional()
    })
  })
)

export class DshOutput {
  private turn?: number
  private ended = false
  private ambiguous = false
  private attempt = 0
  private tokens?: number

  accept(params: unknown, sessionId: string, now: number): ProviderTimelineEvent[] {
    const parsed = report.safeParse(params)
    if (!parsed.success || parsed.data.sessionId !== sessionId || parsed.data._meta?.isReplay) {
      return []
    }
    const { turn, kind, at, count, output } = parsed.data.update
    if (kind === 'start') {
      if (this.turn !== undefined && this.turn !== turn) {
        this.ambiguous = true
      }
      this.turn = turn
      return []
    }
    if (this.ended || this.turn !== turn || this.ambiguous) {
      return []
    }
    if (kind === 'sample') {
      if (!at || !count || now - at > 1500 || now < at) {
        return []
      }
      return [{ type: 'activity', text: '', outputSample: { at, count, attempt: this.attempt } }]
    }
    if (kind === 'end') {
      this.ended = true
      this.tokens = output
    }
    this.attempt++
    return [{ type: 'activity', text: null }]
  }

  read() {
    return !this.ambiguous && this.ended ? this.tokens : undefined
  }
}
