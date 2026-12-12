import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const result = lazyZodSchema(() =>
  z.object({
    context: z
      .object({
        acpUsed: z.number().int().positive(),
        used: z.number().int().positive(),
        window: z.number().int().positive()
      })
      .nullable()
  })
)

export type AntigravityContextRead = z.infer<typeof result>
export function parseAntigravityContext(value: unknown): AntigravityContextRead | null {
  return result.safeParse(value).data ?? null
}
