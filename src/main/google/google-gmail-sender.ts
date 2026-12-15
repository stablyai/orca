import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import { addressOf, formatAddress } from './gmail-mime-message'
import { GMAIL } from './google-gmail-read'

const SendAsSchema = lazyZodSchema(() =>
  z.object({
    sendAs: z
      .array(
        z.object({
          sendAsEmail: z.string(),
          displayName: z.string().optional(),
          isPrimary: z.boolean().optional(),
          verificationStatus: z.string().optional()
        })
      )
      .default([])
  })
)

/** gmail.modify already permits this read. Only a configured, usable alias becomes a From header. */
export async function resolveGmailSender(api: GoogleApi, wanted: string): Promise<string> {
  const email = addressOf(formatAddress(wanted))
  const aliases = await api.get(
    'gmail',
    `${GMAIL}/settings/sendAs?fields=sendAs(sendAsEmail,displayName,isPrimary,verificationStatus)`,
    parseGoogleJson(SendAsSchema)
  )
  const alias = aliases.sendAs.find((entry) => entry.sendAsEmail.toLowerCase() === email)
  if (!alias) {
    throw new GoogleToolError(
      `That From address is not configured for ${api.email}. Add it under Send mail as in Gmail Settings first.`
    )
  }
  if (!alias.isPrimary && alias.verificationStatus !== 'accepted') {
    throw new GoogleToolError(
      'That From address is not verified yet. Verify it in Gmail Settings first.'
    )
  }
  const name = alias.displayName?.trim()
  return formatAddress(
    name ? `"${name.replace(/["\\]/g, '\\$&')}" <${alias.sendAsEmail}>` : alias.sendAsEmail
  )
}
