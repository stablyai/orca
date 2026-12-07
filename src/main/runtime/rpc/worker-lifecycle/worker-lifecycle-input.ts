import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const identifier = lazyZodSchema(() => z.string().regex(/^[\x21-\x7e]{1,128}$/))
const body = lazyZodSchema(() =>
  z
    .string()
    .max(32768)
    .refine((text) => text.trim().length > 0 && Buffer.byteLength(text) <= 32768)
)
const waitMs = lazyZodSchema(() => z.number().int().min(0).max(60000).optional())
export const workerLifecycleInput = lazyZodSchema(() => {
  const identity = { id: identifier, requestId: identifier }
  return z.discriminatedUnion('operation', [
    z
      .object({
        ...identity,
        operation: z.literal('worker_done'),
        outcome: z.enum(['succeeded', 'failed']),
        body
      })
      .strict(),
    z.object({ ...identity, operation: z.literal('heartbeat') }).strict(),
    z.object({ ...identity, operation: z.literal('check'), waitMs }).strict(),
    z.object({ ...identity, operation: z.literal('ask'), question: body }).strict(),
    z
      .object({ ...identity, operation: z.literal('ask_resume'), questionId: identifier, waitMs })
      .strict(),
    z.object({ ...identity, operation: z.literal('receipt') }).strict()
  ])
})
export type WorkerLifecycleInput = z.infer<typeof workerLifecycleInput>
export type WorkerLifecycleOperation = Exclude<WorkerLifecycleInput['operation'], 'receipt'>
