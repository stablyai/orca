import {
  CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE,
  CLAUDE_CLI_NOT_FOUND_MESSAGE,
  CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE,
  CLAUDE_SIGN_IN_FAILED_MESSAGE
} from '../../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  CODEX_LOGIN_CANCELLED_MESSAGE,
  CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
} from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  CLAUDE_HISTORY_NOT_SHARED_MESSAGE,
  CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE
} from '#shared/agent-accounts/claude/claude-history-isolation-result'
import { translate } from '@/i18n/i18n'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

const CODEX_SIGN_IN_FAILED_MESSAGE = 'Codex sign-in failed. Please try again.'

function codexSignInFailedMessage(): string {
  return translate(
    'auto.components.status.bar.StatusBar.codexSignInError',
    CODEX_SIGN_IN_FAILED_MESSAGE
  )
}

function codexSignInTimedOutMessage(): string {
  return translate(
    'auto.components.settings.accountsPaneActionErrors.codexSignInTimedOut',
    'Codex sign-in took too long to finish. Please try again.'
  )
}

export function getCodexAccountErrorDescription(error: unknown): string {
  const message = String((error as Error)?.message ?? error)
    .replace(/^Error occurred in handler for 'codexAccounts:[^']+':\s*/i, '')
    .replace(/^Error invoking remote method 'codexAccounts:[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
  const normalizedMessage = message.toLowerCase()

  // Normalize expected auth failures into actionable guidance without Electron wrappers or raw upstream wording.
  if (message === CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.codexSignInClosedEarly',
      "Codex sign-in didn't finish"
    )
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

  return message && message !== CODEX_SIGN_IN_FAILED_MESSAGE ? message : codexSignInFailedMessage()
}

export function getClaudeAccountErrorDescription(error: unknown): string {
  const message = String((error as Error)?.message ?? error)
    .replace(/^Error occurred in handler for 'claudeAccounts:[^']+':\s*/i, '')
    .replace(/^Error invoking remote method 'claudeAccounts:[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
  if (message === CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.claudeSignInClosedEarly',
      "Claude sign-in didn't finish"
    )
  }
  if (message === CLAUDE_HISTORY_NOT_SHARED_MESSAGE) {
    return translate('accounts.claude.historyNotShared', CLAUDE_HISTORY_NOT_SHARED_MESSAGE)
  }
  if (message === CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE) {
    return translate(
      'accounts.claude.historySharedBeforeFailure',
      CLAUDE_HISTORY_SHARED_BEFORE_FAILURE_MESSAGE
    )
  }
  if (message === CLAUDE_CLI_NOT_FOUND_MESSAGE) {
    return translate(
      'auto.components.settings.accountsPaneActionErrors.claudeCliNotFound',
      'Claude Code CLI not found. Install Claude Code and make sure `{{command}}` is on your {{pathVariable}} (restart Orca if you just installed it), then try again.',
      { command: 'claude', pathVariable: 'PATH' }
    )
  }
  return message && message !== CLAUDE_SIGN_IN_FAILED_MESSAGE
    ? message
    : translate(
        'auto.components.settings.accountsPaneActionErrors.claudeSignInFailed',
        'Claude sign-in failed. Please try again.'
      )
}

/** Onboarding keeps its compact IPC text; known sign-in messages take their localized copy. */
export function getClaudeOnboardingSignInErrorDescription(error: unknown): string | undefined {
  const message = readIpcErrorMessage(error)
  return message === CLAUDE_CLI_NOT_FOUND_MESSAGE || message === CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE
    ? getClaudeAccountErrorDescription(message)
    : message
}

/** Onboarding keeps its compact IPC text; known sign-in messages take their localized copy. */
export function getCodexOnboardingSignInErrorDescription(error: unknown): string | undefined {
  const message = readIpcErrorMessage(error)
  return message === CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
    ? getCodexAccountErrorDescription(message)
    : message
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
