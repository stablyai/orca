import { basename } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { parseVibeSessionTotals, type VibeSessionReading } from './session-reader'

// SessionLogger appends UTC date, time and the first eight UUID characters to its configurable prefix.
export const sessionLoggerDirectory = /^.+_\d{8}_\d{6}_([a-f0-9]{8})$/i

export function sessionLoggerIdMatches(directory: string, id: string) {
  return (
    id.slice(0, 8).toLowerCase() ===
    sessionLoggerDirectory.exec(basename(directory))?.[1].toLowerCase()
  )
}

const metadataSchema = lazyZodSchema(() =>
  z.object({
    session_id: z.uuid(),
    start_time: z.iso.datetime({ offset: true }),
    end_time: z.iso.datetime({ offset: true }),
    environment: z.object({ working_directory: z.string().nullish() }).nullish(),
    config: z.object({ active_model: z.string().nullish() }).nullish(),
    stats: z.object({
      session_prompt_tokens: z.number(),
      session_completion_tokens: z.number(),
      session_cached_tokens: z.number().optional(),
      input_price_per_million: z.number().nullish(),
      cached_input_price_per_million: z.number().nullish(),
      output_price_per_million: z.number().nullish()
    })
  })
)

export function readSessionLoggerUsage(
  directory: string,
  bytes: Buffer | null
): VibeSessionReading | null {
  if (!bytes) {
    return null
  }
  let body: unknown
  try {
    body = JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
  const parsed = metadataSchema.safeParse(body)
  if (!parsed.success || !sessionLoggerIdMatches(directory, parsed.data.session_id)) {
    return null
  }
  const { session_id: id, stats, config, environment, start_time, end_time } = parsed.data
  const reading = parseVibeSessionTotals(
    {
      id,
      createdAt: Date.parse(start_time),
      updatedAt: Date.parse(end_time),
      tokenUsage: {
        inputTokens: stats.session_prompt_tokens,
        outputTokens: stats.session_completion_tokens,
        cachedInputTokens: stats.session_cached_tokens
      }
    },
    id,
    environment?.working_directory ?? null,
    config?.active_model ?? null
  )
  if (reading) {
    // AgentStats serializes unspecified input/output rates as zero; the optional cached rate defaults to null.
    const input = positiveRate(stats.input_price_per_million)
    const cached = stats.cached_input_price_per_million
    reading.event.rates = {
      input,
      output: positiveRate(stats.output_price_per_million),
      cached: cached == null ? input : cached === 0 ? 0 : positiveRate(cached)
    }
  }
  return reading
}

function positiveRate(value: number | null | undefined) {
  return value != null && value > 0 && value <= Number.MAX_SAFE_INTEGER ? value : null
}
