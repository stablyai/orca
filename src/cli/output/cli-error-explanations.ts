import { RuntimeClientError } from '../runtime/connection/types'
import { readableWslDistroCliRefusal } from '../hosts/wsl-distro-cli-refusal'
import { errorMessage } from '#shared/errors/error-message'
import {
  CHAT_OWNED_RESUME_EXPLANATION,
  isChatOwnedResumeRefusal
} from '../terminals/chat-owned-resume-refusal'
import type { CliErrorContext } from './cli-error-context'

// The host refuses an ended terminal with only its wire code.
const BARE_CODE_EXPLANATIONS: ReadonlyMap<string, string> = new Map([
  ['terminal_exited', 'The terminal has exited.'],
  ['terminal_not_writable', 'The terminal is not accepting input; its process may have exited.']
])

/** An error's message in words: bare codes and raw WSL holds become sentences. */
export function readableCliErrorMessage(error: unknown, context: CliErrorContext = {}): string {
  const message = errorMessage(error)
  return readableWslDistroCliRefusal(explainBareCode(error, message, context) ?? message)
}

function explainBareCode(
  error: unknown,
  message: string,
  context: CliErrorContext
): string | undefined {
  if (!(error instanceof RuntimeClientError)) {
    return undefined
  }
  const explanation = isChatOwnedResumeRefusal(error.code, context)
    ? CHAT_OWNED_RESUME_EXPLANATION
    : BARE_CODE_EXPLANATIONS.get(error.code)
  if (!explanation || !message.startsWith(error.code)) {
    return undefined
  }
  // Keep recovery text appended after the code, such as a send's retry request ID.
  return `${explanation}${message.slice(error.code.length)}`
}
