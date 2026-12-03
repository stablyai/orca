import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const openCodeAccountId = lazyZodSchema(() =>
  z.object({ id: z.string(), integrationID: z.string(), revision: z.number() })
)

export const openCodePlainKey = lazyZodSchema(() =>
  z.strictObject({ type: z.literal('key'), key: z.string().min(1) })
)

const readResult = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('accountIds'), ids: z.array(openCodeAccountId) }),
    z.object({
      kind: z.literal('credential'),
      active: z
        .object({ identity: openCodeAccountId, value: openCodePlainKey.nullable() })
        .nullable()
    })
  ])
)

export type OpenCodeStatelessCredentialResult = z.infer<typeof readResult>
export type OpenCodeStatelessCredentialQuery = {
  dbPath: string
  select:
    | { kind: 'accountIds'; integrations: readonly string[] }
    | { kind: 'credential'; integrationID: string }
}

export function parseOpenCodeStatelessCredentialResult(value: unknown) {
  const parsed = readResult.safeParse(value)
  return parsed.success ? parsed.data : null
}
