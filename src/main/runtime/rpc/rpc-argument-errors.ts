import type { ZodError } from 'zod'

export class InvalidArgumentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidArgumentError'
  }
}

// CLI displays the first schema-authored user-facing validation message.
export const formatZodError = (error: ZodError): string =>
  error.issues[0]?.message ?? 'invalid_argument'
