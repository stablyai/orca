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
export function formatZodError(error: ZodError): string {
  const first = error.issues[0]
  if (!first) {
    return 'invalid_argument'
  }
  // Zod's own messages name no field; schema-authored ones already say which flag is wrong.
  const path = first.path.map(String).join('.')
  return path && ZOD_DEFAULT_MESSAGE.test(first.message)
    ? `${path}: ${first.message}`
    : first.message
}

const ZOD_DEFAULT_MESSAGE = /^(Invalid|Too (big|small)|Unrecognized key)/
