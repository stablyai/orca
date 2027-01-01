// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import {
  ACCOUNT_SIGN_IN_HOST_COPY as COPY,
  CODEX_PINNED_PROVIDER_MESSAGE
} from '#shared/host-copy/account-sign-in-host-copy'

// English from codex-app-server-session.ts: a copied Codex sign-in link nobody opened in time.
const CODEX_APP_SERVER_TIMED_OUT = 'codex app-server session exceeded {{limit}}'

/** The text in one of these sentences' only slot; null when `message` is another sentence. */
function slotText(message: string, english: string): string | null {
  const [before, after] = english.split(/\{\{\w+\}\}/)
  return message.length > before.length + after.length &&
    message.startsWith(before) &&
    message.endsWith(after)
    ? message.slice(before.length, message.length - after.length)
    : null
}

/** A failed sign-in in the UI language; null for any other message. Reads the English, not a code:
 *  Electron IPC drops codes, and callers still match a paired host's English to offer a retry. */
export function accountSignInMessageText(message: string, t: Translate): string | null {
  switch (message) {
    case COPY.codexCliNotFound:
      return t('hostCopy.codexCliNotFound', COPY.codexCliNotFound)
    case COPY.codexCliCannotRun:
      return t('hostCopy.codexCliCannotRun', COPY.codexCliCannotRun)
    case COPY.codexLoginExitedWithoutCode:
      return t('hostCopy.codexLoginExitedWithoutCode', COPY.codexLoginExitedWithoutCode)
    case COPY.codexNoSignInLink:
      return t('hostCopy.codexNoSignInLink', COPY.codexNoSignInLink)
    case COPY.codexLoginWithoutEmail:
      return t('hostCopy.codexLoginWithoutEmail', COPY.codexLoginWithoutEmail)
    case COPY.claudeCommandExitedWithoutCode:
      return t('hostCopy.claudeCommandExitedWithoutCode', COPY.claudeCommandExitedWithoutCode)
    case COPY.claudeSignInDenied:
      return t('hostCopy.claudeSignInDenied', COPY.claudeSignInDenied)
    case COPY.claudeSignInTimedOut:
      return t('hostCopy.claudeSignInTimedOut', COPY.claudeSignInTimedOut)
    case COPY.claudePastedCodeRejected:
      return t('hostCopy.claudePastedCodeRejected', COPY.claudePastedCodeRejected)
    case COPY.claudeLoginWithoutEmail:
      return t('hostCopy.claudeLoginWithoutEmail', COPY.claudeLoginWithoutEmail)
  }
  const codexExit = slotText(message, COPY.codexLoginExited)
  if (codexExit) {
    return t('hostCopy.codexLoginExited', COPY.codexLoginExited, { code: codexExit })
  }
  const claudeExit = slotText(message, COPY.claudeCommandExited)
  if (claudeExit) {
    return t('hostCopy.claudeCommandExited', COPY.claudeCommandExited, { code: claudeExit })
  }
  // Electron IPC keeps this error's class name in front of its message.
  const limit = slotText(
    message.replace(/^CodexAppServerTimeoutError: /, ''),
    CODEX_APP_SERVER_TIMED_OUT
  )
  if (limit) {
    return t('hostCopy.codexAppServerTimedOut', CODEX_APP_SERVER_TIMED_OUT, { limit })
  }
  const provider = slotText(message, COPY.codexCustomProviderPinned)
  return (
    provider && t('hostCopy.codexCustomProviderPinned', CODEX_PINNED_PROVIDER_MESSAGE, { provider })
  )
}
