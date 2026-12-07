import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { workerLifecycleNativeRequestSchema } from '../../pty/worker-lifecycle/worker-lifecycle-native-protocol'
import type {
  WorkerLifecyclePtyControl,
  WorkerLifecyclePtyEvent,
  WorkerLifecyclePtyPlan
} from '../../pty/worker-lifecycle/worker-lifecycle-pty-contract'

const id = lazyZodSchema(() => z.string().regex(/^[\x21-\x7e]{1,128}$/))
const file = lazyZodSchema(() =>
  z
    .string()
    .max(4095)
    .refine((value) => isAbsolute(value) && !value.includes('\0'))
)
const pin = lazyZodSchema(() =>
  z
    .object({
      pid: z.number().int().positive().max(0x7fffffff),
      version: z.number().int().nonnegative().max(0xffffffff)
    })
    .strict()
)
const identity = { launchId: id, sessionId: id, incarnationId: id }
const text = lazyZodSchema(() =>
  z.string().refine((value) => value.trim().length > 0 && Buffer.byteLength(value) <= 32768)
)
const result = lazyZodSchema(() =>
  z
    .object({ ok: z.boolean() })
    .catchall(z.unknown())
    .refine((value) => Buffer.byteLength(JSON.stringify(value)) <= 63 * 1024)
)
const plan = lazyZodSchema(() =>
  z
    .object({
      launchId: id,
      helperPath: file,
      socketRoot: file,
      codexNativePath: file,
      launcherPaths: z.array(file).max(4)
    })
    .strict()
)
const control = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ ...identity, action: z.literal('start'), command: text }).strict(),
    z.object({ ...identity, action: z.literal('activate') }).strict(),
    z.object({ ...identity, action: z.literal('response'), id, result }).strict(),
    z.object({ ...identity, action: z.literal('revoke') }).strict()
  ])
)
const event = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ ...identity, kind: z.literal('ready'), socketPath: file, broker: pin }).strict(),
    z.object({ ...identity, kind: z.literal('authenticated'), codex: pin }).strict(),
    z
      .object({
        ...identity,
        kind: z.literal('request'),
        request: workerLifecycleNativeRequestSchema
      })
      .strict(),
    z.object({ ...identity, kind: z.literal('closed') }).strict()
  ])
)

function bounded<T>(schema: z.ZodType<T>, value: unknown): T {
  if (Buffer.byteLength(JSON.stringify(value) ?? '') > 65536) {
    throw new Error('worker_lifecycle_frame_invalid')
  }
  return schema.parse(value)
}

export const parseWorkerLifecyclePlan = (value: unknown): WorkerLifecyclePtyPlan =>
  bounded(plan, value)
export const parseWorkerLifecycleControl = (value: unknown): WorkerLifecyclePtyControl =>
  bounded(control, value)
export const parseWorkerLifecycleEvent = (value: unknown): WorkerLifecyclePtyEvent =>
  bounded(event, value)

export type WorkerLifecycleControlRequest = {
  id: string
  type: 'workerLifecycleControl'
  payload: WorkerLifecyclePtyControl
}
