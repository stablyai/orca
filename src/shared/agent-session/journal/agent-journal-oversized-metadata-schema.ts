import * as z from 'zod'

export function agentJournalOversizedMetadataFields() {
  return {
    typedBy: z
      .discriminatedUnion('by', [
        z.object({ by: z.literal('host') }),
        z.object({
          by: z.literal('device'),
          deviceId: z.string(),
          account: z.string().optional(),
          accountId: z.string().optional(),
          own: z.boolean().optional(),
          computer: z.string().optional(),
          phone: z.string().optional()
        }),
        z.object({
          by: z.literal('agent'),
          deviceId: z.string().optional(),
          own: z.boolean().optional()
        })
      ])
      .optional(),
    typedByOmitted: z.literal(true).optional(),
    originalBytes: z.number().int().nonnegative().optional()
  }
}
