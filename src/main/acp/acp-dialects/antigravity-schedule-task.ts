import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { formatNativeChatDuration } from '../../../shared/native-chat/transcript/turns/native-chat-duration'
import { ellipsizeCodeUnits } from '../../../shared/text/surrogate-safe-text-slice'
import type { AcpBackgroundCallTask } from './acp-dialect'

const LABEL_PART_MAX_CHARS = 120

const scheduleInputSchema = lazyZodSchema(() =>
  z.looseObject({
    DurationSeconds: z.number().nonnegative().optional().catch(undefined),
    CronExpression: z.string().optional().catch(undefined),
    Prompt: z.string().optional().catch(undefined)
  })
)

function bounded(text: string | undefined): string | undefined {
  const line = text?.trim().split('\n', 1)[0]?.trim()
  return line ? ellipsizeCodeUnits(line, LABEL_PART_MAX_CHARS) : undefined
}

/** agy's `schedule` timer or cron, labelled by when it fires and the prompt it wakes with. */
export function antigravityScheduleTask(call: {
  name: string
  input: unknown
}): AcpBackgroundCallTask | undefined {
  if (call.name !== 'schedule') {
    return undefined
  }
  const input = scheduleInputSchema.safeParse(call.input).data
  const when =
    bounded(input?.CronExpression) ??
    (input?.DurationSeconds === undefined
      ? undefined
      : formatNativeChatDuration(input.DurationSeconds))
  const head = when ? `schedule ${when}` : 'schedule'
  const prompt = bounded(input?.Prompt)
  return { kind: 'monitor', label: prompt ? `${head}: ${prompt}` : head }
}
