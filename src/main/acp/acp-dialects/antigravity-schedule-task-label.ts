import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

const SCHEDULE_PROMPT_MAX_CHARS = 80

const scheduleInputSchema = lazyZodSchema(() =>
  z.looseObject({
    DurationSeconds: z.number().finite().optional(),
    duration_seconds: z.number().finite().optional(),
    durationSeconds: z.number().finite().optional(),
    CronExpression: z.string().optional(),
    cron_expression: z.string().optional(),
    cronExpression: z.string().optional(),
    Prompt: z.string().optional(),
    prompt: z.string().optional()
  })
)

function formatCompactDuration(totalSeconds: number): string {
  const rounded = Math.max(1, Math.round(totalSeconds))
  const hours = Math.floor(rounded / 3600)
  const minutes = Math.floor((rounded % 3600) / 60)
  const seconds = rounded % 60
  const parts: string[] = []
  if (hours > 0) {
    parts.push(`${hours}h`)
  }
  if (minutes > 0) {
    parts.push(`${minutes}m`)
  }
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${seconds}s`)
  }
  return parts.join(' ')
}

function summarizePrompt(raw: string | undefined): string | undefined {
  const collapsed = raw?.replace(/\s+/g, ' ').trim()
  if (!collapsed) {
    return undefined
  }
  if (collapsed.length <= SCHEDULE_PROMPT_MAX_CHARS) {
    return collapsed
  }
  return `${sliceAtCodeUnitLimit(collapsed, SCHEDULE_PROMPT_MAX_CHARS - 1).trimEnd()}\u2026`
}

export function antigravityScheduleTaskLabel(call: {
  name: string
  input: unknown
}): string | undefined {
  if (call.name !== 'schedule') {
    return undefined
  }
  const input = scheduleInputSchema.safeParse(call.input).data
  const duration = input?.DurationSeconds ?? input?.duration_seconds ?? input?.durationSeconds
  const cron = (input?.CronExpression ?? input?.cron_expression ?? input?.cronExpression)?.trim()
  const prompt = summarizePrompt(input?.Prompt ?? input?.prompt)
  const trigger =
    duration !== undefined && duration > 0 ? formatCompactDuration(duration) : cron || undefined
  const head = trigger ? `schedule ${trigger}` : 'schedule'
  return prompt ? `${head}: ${prompt}` : head
}
