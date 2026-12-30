import type { ZodError } from 'zod'
import {
  botFailure,
  botFailureEnglish,
  type BotFailure,
  type BotFailureCode,
  type BotFailureParams
} from '#shared/bots/core/bot-failure-copy'

export class InvalidArgumentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidArgumentError'
  }
}

// A bot setup validation refusal keeps invalid_argument for CLI and older clients, while
// newer readers can translate the same message by code.
export class BotFailureInvalidArgumentError extends InvalidArgumentError {
  readonly data: { botFailure: BotFailure }

  constructor(code: BotFailureCode, params?: BotFailureParams) {
    const failure = botFailure(code, params)
    super(botFailureEnglish(failure))
    this.data = { botFailure: failure }
  }
}

// CLI displays the first schema-authored user-facing validation message.
export const formatZodError = (error: ZodError): string =>
  error.issues[0]?.message ?? 'invalid_argument'
