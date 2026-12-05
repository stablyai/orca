import * as z from 'zod'

/** Orca Cloud's answer: a value, or why the computer's account can't give one. */
export function cloudOperation<Schema extends z.ZodType>(value: Schema) {
  return z.union([
    z.looseObject({ status: z.literal('ok'), value }),
    z.looseObject({ status: z.literal('unconfigured'), message: z.string().optional() }),
    z.looseObject({ status: z.literal('reconnect-required') })
  ])
}
