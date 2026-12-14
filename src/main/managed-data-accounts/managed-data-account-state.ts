import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

/** `accounts.json` for one provider; `signedOutAt` is set only after Orca saw a sign-in fail. */
export const managedDataAccountStateSchema = lazyZodSchema(() =>
  z.object({
    accounts: z
      .array(
        z.object({
          id: z.uuid(),
          label: z.string().min(1).max(120),
          integrations: z.array(z.string()).max(64),
          credentialIds: z.array(z.string().min(1)).max(64).optional(),
          createdAt: z.number(),
          signedOutAt: z.number().optional()
        })
      )
      .max(64),
    activeAccountId: z.uuid().nullable()
  })
)
