import {
  CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE,
  CLAUDE_CLI_NOT_FOUND_MESSAGE,
  CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE,
  CLAUDE_SIGN_IN_FAILED_MESSAGE
} from '#shared/agent-accounts/claude/claude-sign-in-link'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '#shared/agent-accounts/codex/codex-auth-errors'
import { HOST_COPY } from '#shared/host-copy/host-copy'
import { accountSignInMessageText } from '@/lib/host-copy/account-sign-in-host-copy-text'
import { claudeHostCopyText } from '@/lib/host-copy/claude-host-copy-text'
import { translate } from '@/i18n/i18n'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

// Electron IPC keeps only the English of HOST_COPY's claudeLoginAlreadyUsed and claudeLoginMismatch.
const CLAUDE_LOGIN_ALREADY_USED =
  /^You signed in as (?<login>.+), which another Claude account already uses\. Sign in again as (?<account>.+)\.$/
const CLAUDE_LOGIN_MISMATCH =
  /^You signed in as (?<login>.+), not (?<account>.+)\. Sign in again as \k<account>, or add it as a new account\.$/

function codexSignInFailedMessage(): string {
  return translate(
    'auto.components.status.bar.StatusBar.codexSignInError',
    HOST_COPY.codexSignInFailed
  )
}

function codexSignInTimedOutMessage(): string {
  return translate(
    'auto.components.settings.accountsPaneActionErrors.codexSignInTimedOut',
    HOST_COPY.codexSignInTimedOut
  )
}

/** A Codex sign-in failure main sent as fixed English, in the UI language; null for any other message. */
function codexSignInFailureText(message: string): string | null {
  switch (message) {
    case CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE:
      return translate(
        'auto.components.settings.accountsPaneActionErrors.codexSignInClosedEarly',
        "Codex sign-in didn't finish"
      )
    case HOST_COPY.codexSignInTimedOut:
      return codexSignInTimedOutMessage()
    case HOST_COPY.codexSignInFailed:
      return codexSignInFailedMessage()
    default:
      return accountSignInMessageText(message, translate)
  }
}

export function getCodexAccountErrorDescription(error: unknown): string {
  const message = String((error as Error)?.message ?? error)
    .replace(/^Error occurred in handler for 'codexAccounts:[^']+':\s*/i, '')
    .replace(/^Error invoking remote method 'codexAccounts:[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
  const normalizedMessage = message.toLowerCase()

  // Normalize expected auth failures into actionable guidance without Electron wrappers or raw upstream wording.
  const signInText = codexSignInFailureText(message)
  if (signInText) {
    return signInText
  }
  if (normalizedMessage.includes('timed out waiting for codex login to finish')) {
    return codexSignInTimedOutMessage()
  }
  if (normalizedMessage.includes('codex sign-in took too long to finish')) {
    return codexSignInTimedOutMessage()
  }
  if (
    normalizedMessage.includes('auth error 502') ||
    normalizedMessage.includes('gateway') ||
    normalizedMessage.includes('bad gateway')
  ) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.codexSignInUnavailable',
      'Codex sign-in is temporarily unavailable. Please try again in a minute.'
    )
  }
  if (normalizedMessage.startsWith('codex login failed:')) {
    const loginMessage = message.slice('Codex login failed:'.length).trim()
    return loginMessage || codexSignInFailedMessage()
  }

  return message || codexSignInFailedMessage()
}

/** A sign-in refusal main sent as fixed English, in the UI language; null for any other message. */
function claudeSignInRefusalText(message: string): string | null {
  if (message === CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.claudeSignInClosedEarly',
      "Claude sign-in didn't finish"
    )
  }
  if (message === CLAUDE_CLI_NOT_FOUND_MESSAGE) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.claudeCliNotFound',
      'Claude Code CLI not found. Install Claude Code and make sure `{{command}}` is on your {{pathVariable}} (restart Orca if you just installed it), then try again.',
      { command: 'claude', pathVariable: 'PATH' }
    )
  }
  if (message === CLAUDE_SIGN_IN_FAILED_MESSAGE) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.claudeSignInFailed',
      'Claude sign-in failed. Please try again.'
    )
  }
  const signInText = accountSignInMessageText(message, translate)
  if (signInText) {
    return signInText
  }
  if (message === HOST_COPY.claudeAccountAlreadyAdded) {
    return claudeHostCopyText('claudeAccountAlreadyAdded', translate)
  }
  // An organization name holding this separator makes the split ambiguous: keep the English.
  if (message.split('. Sign in again as ').length !== 2) {
    return null
  }
  const alreadyUsed = CLAUDE_LOGIN_ALREADY_USED.exec(message)
  const mismatch = CLAUDE_LOGIN_MISMATCH.exec(message)
  // Names can make one sentence fit both patterns: keep the English.
  if (alreadyUsed && mismatch) {
    return null
  }
  if (alreadyUsed) {
    return claudeHostCopyText('claudeLoginAlreadyUsed', translate, alreadyUsed.groups)
  }
  return mismatch && claudeHostCopyText('claudeLoginMismatch', translate, mismatch.groups)
}

export function getClaudeAccountErrorDescription(error: unknown): string {
  const message = String((error as Error)?.message ?? error)
    .replace(/^Error occurred in handler for 'claudeAccounts:[^']+':\s*/i, '')
    .replace(/^Error invoking remote method 'claudeAccounts:[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
  return claudeSignInRefusalText(message || CLAUDE_SIGN_IN_FAILED_MESSAGE) ?? message
}

/** Onboarding keeps its compact IPC text; known sign-in messages take their localized copy. */
export function getClaudeOnboardingSignInErrorDescription(error: unknown): string | undefined {
  const message = readIpcErrorMessage(error)
  return message && (claudeSignInRefusalText(message) ?? message)
}

/** Onboarding keeps its compact IPC text; known sign-in messages take their localized copy. */
export function getCodexOnboardingSignInErrorDescription(error: unknown): string | undefined {
  const message = readIpcErrorMessage(error)
  return message && (codexSignInFailureText(message) ?? message)
}

export function isCodexAccountCancellation(error: unknown): boolean {
  return (
    getCodexAccountErrorDescription(error).toLowerCase() ===
    CODEX_LOGIN_CANCELLED_MESSAGE.toLowerCase()
  )
}

export function isClaudeAccountCancellation(error: unknown): boolean {
  return getClaudeAccountErrorDescription(error).toLowerCase() === 'claude sign-in was cancelled.'
}

/** The sign-in found no program; Electron IPC keeps only main's fixed English. */
export function isCodexProgramMissing(error: unknown): boolean {
  return readIpcErrorMessage(error) === HOST_COPY.codexCliNotFound
}

export function isClaudeProgramMissing(error: unknown): boolean {
  return readIpcErrorMessage(error) === CLAUDE_CLI_NOT_FOUND_MESSAGE
}

export function isCodexSignInClosedEarly(error: unknown): boolean {
  return readIpcErrorMessage(error) === CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
}

export function isClaudeSignInClosedEarly(error: unknown): boolean {
  return readIpcErrorMessage(error) === CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE
}

/** A select refused because the account's folder holds no usable login. */
export function isClaudeAccountNeedsSignIn(error: unknown): boolean {
  return getClaudeAccountErrorDescription(error) === CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE
}
