import { findInErrorChain } from '../../provider-process/provider-error-chain'

/** Why a bot's chosen account can't be used, in words written for its owner. */
export class BotAccountError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BotAccountError'
  }
}

export function botAccountErrorOf(error: unknown): BotAccountError | undefined {
  return findInErrorChain(error, (cause) => (cause instanceof BotAccountError ? cause : undefined))
}
