import type { ZodError } from 'zod'
import type { BotFailureError } from '#shared/bots/core/bot-failure-copy'

export class InvalidArgumentError extends Error {
  constructor(
    message: string,
    readonly data?: BotFailureError['data']
  ) {
    super(message)
    this.name = 'InvalidArgumentError'
  }
}

// CLI displays the first schema-authored user-facing validation message.
export const formatZodError = (error: ZodError): string =>
  error.issues[0]?.message ?? 'invalid_argument'
