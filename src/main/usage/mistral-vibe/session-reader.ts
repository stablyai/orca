import { readVibeProjection } from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-projection'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { MistralVibeUsageParsedEvent } from './types'

const tokens = () => z.number().int().nonnegative().safe()
const publicSession = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    createdAt: tokens(),
    updatedAt: tokens(),
    tokenUsage: z
      .object({
        inputTokens: tokens(),
        outputTokens: tokens(),
        cachedInputTokens: tokens().default(0)
      })
      .nullable()
  })
)
const projectionSchema = lazyZodSchema(() =>
  z.object({
    session_id: z.string(),
    session_api: z.object({
      agent_config: z.object({
        workdir: z.string().nullable(),
        completion: z.object({ model: z.string().optional() }).optional()
      }),
      turn_outcomes: z.record(z.string(), z.unknown()).optional()
    }),
    snapshot: z.object({ session: z.unknown() })
  })
)

export type VibeSessionReading = {
  event: MistralVibeUsageParsedEvent
  startedAt: string
  turns: number
}

export function parseVibeSessionProjection(
  value: unknown,
  expectedSessionId: string
): VibeSessionReading | null {
  const parsed = projectionSchema.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const { snapshot, session_api: api, session_id: id } = parsed.data
  if (id !== expectedSessionId) {
    return null
  }
  return parseVibeSessionTotals(
    snapshot.session,
    id,
    api.agent_config.workdir,
    api.agent_config.completion?.model ?? null,
    Object.keys(api.turn_outcomes ?? {}).length
  )
}

export function parseVibeSessionTotals(
  value: unknown,
  id: string,
  cwd: string | null,
  model: string | null,
  turns = 0
): VibeSessionReading | null {
  const parsed = publicSession.safeParse(value)
  if (!parsed.success) {
    return null
  }
  const session = parsed.data
  const usage = session.tokenUsage
  if (session.id !== id || !usage) {
    return null
  }
  const totalTokens = usage.inputTokens + usage.outputTokens
  if (!Number.isSafeInteger(totalTokens) || totalTokens === 0) {
    return null
  }
  const at = new Date(session.updatedAt)
  const start = new Date(session.createdAt)
  if (!Number.isFinite(at.getTime()) || !Number.isFinite(start.getTime())) {
    return null
  }
  return {
    startedAt: start.toISOString(),
    turns,
    event: {
      sessionId: id,
      eventKey: id,
      timestamp: at.toISOString(),
      cwd,
      model,
      inputTokens: usage.inputTokens,
      cachedInputTokens: Math.min(usage.inputTokens, usage.cachedInputTokens),
      outputTokens: usage.outputTokens,
      reasoningOutputTokens: 0,
      totalTokens
    }
  }
}

export async function readVibeSession(
  directory: string,
  beforeHistoryRead?: () => Promise<void>
): Promise<VibeSessionReading | null> {
  const { projection, sessionId } = await readVibeProjection(
    directory,
    undefined,
    'projection',
    beforeHistoryRead
  )
  return parseVibeSessionProjection(projection, sessionId)
}

export { readVibeProjection } from '../../native-chat/transcript-history/mistral-vibe/vibe-stored-projection'
