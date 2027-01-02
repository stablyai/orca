import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const Launch = lazyZodSchema(() =>
  z.object({
    name: z.string().nullable().optional(),
    launch: z.unknown().optional(),
    agent: z.string().nullable().optional()
  })
)
export function launchOptions(value: unknown): z.infer<typeof Launch> {
  try {
    return Launch.parse(JSON.parse(typeof value === 'string' ? value : '{}'))
  } catch {
    return {}
  }
}
