import * as z from 'zod'
import { lazyZodSchema } from '../../../../src/shared/schema/lazy-zod-schema'

/** What the sign-in service says of the account's computers: the keys of those signed in now. */
export const ComputerKeys = lazyZodSchema(() =>
  z.object({
    keys: z.array(z.string()),
    /** One of them runs an Orca that sends no key yet. */
    olderComputers: z.boolean(),
    /** `off` only on the service's word: the list of computers counts as it is. */
    check: z.enum(['on', 'off'])
  })
)
export type ComputerKeys = z.infer<typeof ComputerKeys>

export function isConfirmed(known: ComputerKeys | null, publicKey: string): boolean {
  return known !== null && (known.check === 'off' || known.keys.includes(publicKey))
}
