import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const RecordedFallback = lazyZodSchema(() =>
  z.looseObject({
    terminal: z.string().nullish(),
    fallbackAgents: z.array(z.string()).nullish(),
    fallbackEntries: z.array(z.unknown()).nullish(),
    agentFallback: z
      .looseObject({ ran: z.array(z.string()), fromDispatchId: z.string().nullish() })
      .nullish()
  })
)

/** What a worker's start options say of its fallback list and the move that started it. */
export function readRecordedFallback(raw: string): z.infer<typeof RecordedFallback> | undefined {
  try {
    const parsed = RecordedFallback.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}
