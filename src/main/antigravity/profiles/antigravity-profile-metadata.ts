import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import * as paths from './antigravity-profile-paths'

export const row = lazyZodSchema(() =>
  z.object({
    id: z.string().refine(paths.isValidAntigravityAccountId),
    email: z.string().nullable(),
    subject: z.string().nullable(),
    displayName: z.string().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    authMethod: z.string(),
    needsReauth: z.boolean(),
    retiring: z.string().optional(),
    grant: z.string().optional()
  })
)
export const metadata = lazyZodSchema(() =>
  z
    .object({
      revision: z.string().min(1),
      accounts: z.array(row),
      vaultVersion: z.string().optional(),
      migratedIds: z.array(z.string()).optional(),
      removedIds: z.array(z.string()).optional(),
      selectedAccountId: z.string().min(1).nullable()
    })
    .transform((s) => ({ ...s, byId: new Map(s.accounts.map((a) => [a.id, a])) }))
    .refine(
      ({ accounts, byId, selectedAccountId: id }) =>
        byId.size === accounts.length && (id === null || byId.has(id))
    )
)
export type ProfileAccounts = z.infer<typeof metadata>
