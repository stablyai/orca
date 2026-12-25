import { RuntimeClientError } from '../runtime/connection/types'
import { readableWslDistroCliRefusal } from '../hosts/wsl-distro-cli-refusal'
import { errorMessage } from '../../shared/errors/error-message'

// The host refuses an ended terminal with only its wire code.
const BARE_CODE_EXPLANATIONS: ReadonlyMap<string, string> = new Map([
  ['terminal_exited', 'The terminal has exited.'],
  ['terminal_not_writable', 'The terminal is not accepting input; its process may have exited.']
])

/** An error's message in words: bare codes and raw WSL holds become sentences. */
export function readableCliErrorMessage(error: unknown): string {
  const message = errorMessage(error)
  return readableWslDistroCliRefusal(explainBareCode(error, message) ?? message)
}

function explainBareCode(error: unknown, message: string): string | undefined {
  if (!(error instanceof RuntimeClientError)) {
    return undefined
  }
  const explanation = BARE_CODE_EXPLANATIONS.get(error.code)
  if (!explanation || !message.startsWith(error.code)) {
    return undefined
  }
  // Keep recovery text appended after the code, such as a send's retry request ID.
  return `${explanation}${message.slice(error.code.length)}`
}
