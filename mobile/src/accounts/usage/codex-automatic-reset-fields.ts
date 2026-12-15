import * as z from 'zod'

const AutomaticResetStatusSchema = z
  .enum(['reset', 'nothingToReset', 'noCredit', 'alreadyRedeemed', 'retrying', 'offerChanged'])
  .optional()

export const CodexAutomaticResetFields = {
  autoUseExpiringReset: z.boolean().optional(),
  autoUseResetOnLowQuota: z.boolean().optional(),
  expiringResetStatus: AutomaticResetStatusSchema,
  lowQuotaResetStatus: AutomaticResetStatusSchema
}
