import { afterEach, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE,
  CLAUDE_CLI_NOT_FOUND_MESSAGE,
  CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE,
  CLAUDE_SIGN_IN_FAILED_MESSAGE
} from '../../../../shared/agent-accounts/claude/claude-sign-in-link'
import { CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  getClaudeAccountErrorDescription,
  getClaudeOnboardingSignInErrorDescription,
  getCodexAccountErrorDescription,
  getCodexOnboardingSignInErrorDescription,
  isClaudeAccountCancellation,
  isClaudeAccountNeedsSignIn,
  isClaudeSignInClosedEarly,
  isCodexAccountCancellation,
  isCodexSignInClosedEarly
} from './provider-account-action-errors'

const PSEUDO_LOCALE = 'x-pseudo'
const PSEUDO_CLI_NOT_FOUND = '[pseudo] `{{command}}` missing from {{pathVariable}}'
const PSEUDO_CLAUDE_CLOSED_EARLY = '[pseudo] Claude closed early'
const PSEUDO_CODEX_CLOSED_EARLY = '[pseudo] Codex closed early'

// The ways the main-process error reaches the renderer: bare, and both Electron IPC wrappers.
function viaIpc(message: string): Error[] {
  return [
    new Error(message),
    new Error(`Error invoking remote method 'claudeAccounts:add': Error: ${message}`),
    new Error(`Error occurred in handler for 'claudeAccounts:add': Error: ${message}`)
  ]
}

const UNRELATED_ERRORS = {
  auth: 'Claude sign-in was denied. Please try again.',
  network:
    'Claude command failed: Unable to connect to API (ENOTFOUND)\nRetrying in 5s\nGive up after 3 attempts',
  cancel: 'Claude sign-in was cancelled.',
  unknown: 'Something unexpected happened.',
  // A missing-CLI sentence inside other output is not the producer's missing-CLI error.
  embedded: `Claude command failed: ${CLAUDE_CLI_NOT_FOUND_MESSAGE}`
}

async function usePseudoLocale(): Promise<void> {
  i18n.addResourceBundle(PSEUDO_LOCALE, 'translation', {
    auto: {
      components: {
        settings: {
          accountsPaneActionErrors: {
            claudeCliNotFound: PSEUDO_CLI_NOT_FOUND,
            claudeSignInClosedEarly: PSEUDO_CLAUDE_CLOSED_EARLY,
            codexSignInClosedEarly: PSEUDO_CODEX_CLOSED_EARLY
          }
        }
      }
    }
  })
  await i18n.changeLanguage(PSEUDO_LOCALE)
}

afterEach(async () => {
  await i18n.changeLanguage('en')
  i18n.removeResourceBundle(PSEUDO_LOCALE, 'translation')
})

describe('getClaudeAccountErrorDescription missing Claude Code CLI', () => {
  it('renders the exact English producer text through every IPC wrapper', () => {
    for (const error of viaIpc(CLAUDE_CLI_NOT_FOUND_MESSAGE)) {
      expect(getClaudeAccountErrorDescription(error)).toBe(CLAUDE_CLI_NOT_FOUND_MESSAGE)
    }
  })

  it('uses the localized copy with the command and PATH interpolated', async () => {
    await usePseudoLocale()
    for (const error of viaIpc(CLAUDE_CLI_NOT_FOUND_MESSAGE)) {
      expect(getClaudeAccountErrorDescription(error)).toBe('[pseudo] `claude` missing from PATH')
    }
  })

  it('leaves unrelated errors as they were', async () => {
    await usePseudoLocale()
    for (const message of Object.values(UNRELATED_ERRORS)) {
      for (const error of viaIpc(message)) {
        expect(getClaudeAccountErrorDescription(error)).toBe(message)
      }
    }
    expect(getClaudeAccountErrorDescription(new Error(CLAUDE_SIGN_IN_FAILED_MESSAGE))).toBe(
      CLAUDE_SIGN_IN_FAILED_MESSAGE
    )
  })
})

describe('getClaudeOnboardingSignInErrorDescription', () => {
  it('renders the exact English producer text through every IPC wrapper', () => {
    for (const error of viaIpc(CLAUDE_CLI_NOT_FOUND_MESSAGE)) {
      expect(getClaudeOnboardingSignInErrorDescription(error)).toBe(CLAUDE_CLI_NOT_FOUND_MESSAGE)
    }
  })

  it('uses the localized copy with the command and PATH interpolated', async () => {
    await usePseudoLocale()
    for (const error of viaIpc(CLAUDE_CLI_NOT_FOUND_MESSAGE)) {
      expect(getClaudeOnboardingSignInErrorDescription(error)).toBe(
        '[pseudo] `claude` missing from PATH'
      )
    }
  })

  it('keeps the compact IPC text it showed before for auth, network, cancel and unknown errors', async () => {
    await usePseudoLocale()
    for (const message of Object.values(UNRELATED_ERRORS)) {
      for (const error of viaIpc(message)) {
        expect(getClaudeOnboardingSignInErrorDescription(error)).toBe(readIpcErrorMessage(error))
      }
    }
    // The network control spans lines; onboarding still shows only the first.
    expect(getClaudeOnboardingSignInErrorDescription(new Error(UNRELATED_ERRORS.network))).toBe(
      'Claude command failed: Unable to connect to API (ENOTFOUND)'
    )
    expect(getClaudeOnboardingSignInErrorDescription(new Error(UNRELATED_ERRORS.cancel))).toBe(
      'Claude sign-in was cancelled.'
    )
  })

  it('still shows no description when there is no error message', () => {
    expect(
      getClaudeOnboardingSignInErrorDescription(
        new Error("Error invoking remote method 'claudeAccounts:add': ")
      )
    ).toBeUndefined()
    expect(getClaudeOnboardingSignInErrorDescription('not an Error')).toBeUndefined()
  })
})

describe('isClaudeAccountNeedsSignIn', () => {
  it('matches the select refusal through every IPC wrapper and only that refusal', () => {
    for (const error of viaIpc(CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE)) {
      expect(isClaudeAccountNeedsSignIn(error)).toBe(true)
    }
    for (const message of [...Object.values(UNRELATED_ERRORS), CLAUDE_SIGN_IN_FAILED_MESSAGE]) {
      expect(isClaudeAccountNeedsSignIn(new Error(message))).toBe(false)
    }
  })
})

describe('closed-early sign-in errors', () => {
  it('renders plain and localized copy for Codex and Claude through every IPC wrapper', async () => {
    const codexIpcErrors = [
      new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE),
      new Error(
        `Error invoking remote method 'codexAccounts:add': Error: ${CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE}`
      ),
      new Error(
        `Error occurred in handler for 'codexAccounts:add': Error: ${CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE}`
      )
    ]
    for (const error of codexIpcErrors) {
      expect(getCodexAccountErrorDescription(error)).toBe(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE)
      expect(getCodexOnboardingSignInErrorDescription(error)).toBe(
        CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE
      )
      expect(isCodexSignInClosedEarly(error)).toBe(true)
      expect(isCodexAccountCancellation(error)).toBe(false)
    }
    for (const error of viaIpc(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)) {
      expect(getClaudeAccountErrorDescription(error)).toBe(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)
      expect(getClaudeOnboardingSignInErrorDescription(error)).toBe(
        CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE
      )
      expect(isClaudeSignInClosedEarly(error)).toBe(true)
      expect(isClaudeAccountCancellation(error)).toBe(false)
    }
    expect(isCodexSignInClosedEarly(new Error(UNRELATED_ERRORS.unknown))).toBe(false)
    expect(isClaudeSignInClosedEarly(new Error(UNRELATED_ERRORS.unknown))).toBe(false)

    await usePseudoLocale()
    for (const error of codexIpcErrors) {
      expect(getCodexAccountErrorDescription(error)).toBe(PSEUDO_CODEX_CLOSED_EARLY)
      expect(getCodexOnboardingSignInErrorDescription(error)).toBe(PSEUDO_CODEX_CLOSED_EARLY)
    }
    for (const error of viaIpc(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)) {
      expect(getClaudeAccountErrorDescription(error)).toBe(PSEUDO_CLAUDE_CLOSED_EARLY)
      expect(getClaudeOnboardingSignInErrorDescription(error)).toBe(PSEUDO_CLAUDE_CLOSED_EARLY)
    }
  })
})
