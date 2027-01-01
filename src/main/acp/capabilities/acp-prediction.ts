import { randomUUID } from 'node:crypto'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import {
  predictionResult,
  predictionUsageSchema,
  type PredictionCapability,
  type PredictionSource
} from '../../native-chat/prompt-suggestions/session-prediction'
import { AcpRequestTimeoutError } from '../transport/acp-errors'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

// The optional extension is documented in docs/agents-md-refs/session-prompt-suggestions.md.
const mode = lazyZodSchema(() => z.enum(['native', 'session', 'isolated']))
const hello = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    mode,
    toolFree: z.literal(true),
    persistent: z.literal(false),
    sameAccount: z.literal(true)
  })
)
const offer = lazyZodSchema(() =>
  z.object({
    token: z.string().min(1).max(256),
    model: z.string().min(1).max(160),
    provider: z.string().min(1).max(100),
    context: z.number().int().positive().optional(),
    previousUsage: predictionUsageSchema.optional(),
    usage: predictionUsageSchema.optional(),
    effort: z.string().max(32).optional(),
    text: z.string().max(500).optional()
  })
)
const acpReply = lazyZodSchema(() =>
  predictionResult.extend({
    version: z.literal(1),
    id: z.uuid(),
    token: z.string().max(256)
  })
)
type Negotiation = {
  mode: z.infer<typeof mode> | 'blocked'
  completedAt?: number
  turnId?: string
  offer?: z.infer<typeof offer>
}
const negotiated = new WeakMap<AcpStructuredLane, Negotiation>()
export function negotiatePrediction(lane: AcpStructuredLane, value: unknown) {
  const parsed = hello.safeParse(value)
  if (value === undefined) {
    negotiated.delete(lane)
    return
  }
  // An unknown version may already generate a suggestion. Never start a second source.
  negotiated.set(lane, { mode: parsed.success ? parsed.data.mode : 'blocked' })
}
export function observePredictionOffer(lane: AcpStructuredLane, promptId: string, value: unknown) {
  const state = negotiated.get(lane)
  if (!state) {
    return
  }
  state.completedAt = Date.now()
  state.turnId = spellProviderTimelineKey(lane.translator.providerSessionId, {
    source: 'provider',
    value: promptId
  })
  state.offer = offer.safeParse(value).data
}

export function acpPrediction(
  lane: AcpStructuredLane,
  connection: Pick<AcpStructuredConnection, 'requestExtension'>,
  source: PredictionSource,
  model: string | undefined,
  current: () => boolean
): PredictionCapability | null {
  const state = negotiated.get(lane)
  if (!state) {
    return null
  }
  if (state.mode === 'blocked') {
    return { kind: 'blocked' }
  }
  if (state.mode !== 'native' && !source.allowSession) {
    return null
  }
  const { offer: ticket, completedAt, mode } = state
  if (
    !ticket ||
    !completedAt ||
    state.turnId !== source.turnId ||
    (!model && mode !== 'native') ||
    (model && model !== ticket.model && model !== `${ticket.provider}/${ticket.model}`)
  ) {
    return { kind: 'blocked' }
  }
  const valid = () => current() && state.offer === ticket
  const target = {
    provider: ticket.provider,
    model: ticket.model,
    effort: ticket.effort,
    current: valid
  }
  if (mode === 'native') {
    return { ...target, kind: mode, text: ticket.text, usage: ticket.usage }
  }
  return {
    ...target,
    kind: mode,
    completedAt,
    context: ticket.context,
    previousUsage: ticket.previousUsage,
    async sample(signal, summary) {
      if (!valid() || signal.aborted) {
        return null
      }
      const id = randomUUID()
      const params = {
        sessionId: lane.translator.providerSessionId,
        token: ticket.token,
        id,
        version: 1
      }
      const cancel = () => {
        void Promise.resolve()
          .then(() => connection.requestExtension('_orca/prediction/cancel', params, 1500))
          .catch(() => {})
      }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const response = await waitForPromiseWithSignal(
          connection.requestExtension(
            '_orca/prediction',
            {
              ...params,
              model: ticket.model,
              provider: ticket.provider,
              mode,
              maxOutputTokens: 256,
              instruction:
                'Return only the next short user message or NO_PREDICTION. Never use tools.',
              ...(mode === 'isolated' ? { summary } : {}),
              deadlineMs: 15000
            },
            15000
          ),
          signal
        )
        const reply = acpReply.safeParse(response)
        return reply.success && reply.data.id === id && reply.data.token === ticket.token
          ? reply.data
          : null
      } catch (error) {
        if (error instanceof AcpRequestTimeoutError && !signal.aborted) {
          cancel()
        }
        throw error
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
  }
}
