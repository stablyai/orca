import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { z } from 'zod'

const positive = lazyZodSchema(() => z.number().int().positive().max(0x7fffffff))
const version = lazyZodSchema(() => z.number().int().nonnegative().max(0xffffffff))
const pin = lazyZodSchema(() => z.object({ pid: positive, version }).strict())
const identifier = lazyZodSchema(() => z.string().regex(/^[\x21-\x7e]{1,128}$/))
const text = lazyZodSchema(() =>
  z.string().refine((value) => value.trim().length > 0 && Buffer.byteLength(value) <= 32768)
)
const waitMs = lazyZodSchema(() => z.number().int().min(0).max(60000))
export const workerLifecycleNativeRequestSchema = lazyZodSchema(() =>
  z.discriminatedUnion('operation', [
    z
      .object({
        type: z.literal('request'),
        id: identifier,
        operation: z.literal('worker_done'),
        requestId: identifier,
        outcome: z.enum(['succeeded', 'failed']),
        body: text
      })
      .strict(),
    z
      .object({
        type: z.literal('request'),
        id: identifier,
        operation: z.literal('receipt'),
        requestId: identifier
      })
      .strict(),
    z
      .object({
        type: z.literal('request'),
        id: identifier,
        operation: z.literal('heartbeat'),
        requestId: identifier
      })
      .strict(),
    z
      .object({
        type: z.literal('request'),
        id: identifier,
        operation: z.literal('check'),
        requestId: identifier,
        waitMs: waitMs.optional()
      })
      .strict(),
    z
      .object({
        type: z.literal('request'),
        id: identifier,
        operation: z.literal('ask'),
        requestId: identifier,
        question: text
      })
      .strict(),
    z
      .object({
        type: z.literal('request'),
        id: identifier,
        operation: z.literal('ask_resume'),
        requestId: identifier,
        questionId: identifier,
        waitMs: waitMs.optional()
      })
      .strict()
  ])
)
const event = lazyZodSchema(() =>
  z.union([
    z.discriminatedUnion('type', [
      z
        .object({ type: z.literal('ready'), protocol: z.literal(2), pid: positive, version })
        .strict(),
      z
        .object({
          type: z.literal('registered'),
          id: identifier,
          anchorMode: z.enum(['shell', 'login']),
          anchorPid: positive,
          anchorVersion: version,
          shellPid: positive,
          shellVersion: version
        })
        .strict(),
      z.object({ type: z.literal('activated'), id: identifier }).strict(),
      z.object({ type: z.literal('revoked'), id: identifier }).strict(),
      z
        .object({ type: z.literal('authenticated'), codexPid: positive, codexVersion: version })
        .strict()
    ]),
    workerLifecycleNativeRequestSchema
  ])
)
export type WorkerLifecycleNativeEvent = z.infer<typeof event>
export type WorkerLifecycleNativeRequest = z.infer<typeof workerLifecycleNativeRequestSchema>
export type WorkerLifecycleProcessPin = z.infer<typeof pin>
export type WorkerLifecycleNativeResult = { ok: boolean; [key: string]: unknown }
export type WorkerLifecycleRegistered = Extract<WorkerLifecycleNativeEvent, { type: 'registered' }>

export function parseWorkerLifecycleNativeEvent(
  value: unknown
): WorkerLifecycleNativeEvent | undefined {
  const parsed = event.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
