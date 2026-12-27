// A kept share's Relay credential, as its store reads it back.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const Text = lazyZodSchema(() => z.string().min(1))

export const ResumeCredential = lazyZodSchema(() =>
  z.looseObject({
    token: Text,
    hash: Text,
    version: z.number().int().positive(),
    // Where the host's relay is now: it can move cells after the invite.
    relay: z.looseObject({ cellUrl: Text, relayHostId: Text }),
    // When it was installed or last renewed here: a share riding another's link must renew its own.
    renewedAt: z.number().optional()
  })
)
