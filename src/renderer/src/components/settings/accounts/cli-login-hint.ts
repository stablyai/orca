import type { Translate } from '@/i18n/use-translate'
import { cliLoginIsSaved } from './add-cli-login'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

/** Says whose login the CLI's own one is and, where that is known, whether Orca keeps it too. */
export function cliLoginHint(
  provider: 'claude' | 'codex',
  model: Pick<
    AccountsPaneSectionModel,
    | 'accountRuntime'
    | 'accountRuntimeSentenceLabel'
    | 'claudeAccounts'
    | 'codexAccounts'
    | 'isRemoteAccountScope'
  >,
  signedOut: boolean | 'unread',
  t: Translate
): string {
  return cliLoginHintText(
    signedOut === 'unread' ? null : cliLoginIsSaved(provider, model),
    signedOut === true,
    model.accountRuntime.runtime === 'host' && !model.isRemoteAccountScope,
    model.accountRuntimeSentenceLabel,
    t
  )
}

/** `saved`: null where that can't be told. */
export function cliLoginHintText(
  saved: boolean | null,
  signedOut: boolean,
  here: boolean,
  host: string,
  t: Translate
): string {
  if (here) {
    if (signedOut) {
      return t('accounts.cliLogin.hereSignedOut', "This machine's login, signed out")
    }
    return saved === null
      ? t('accounts.cliLogin.hereOnly', "This machine's login")
      : saved
        ? t('accounts.cliLogin.hereSaved', "This machine's login, also saved in Orca")
        : t('accounts.cliLogin.here', "This machine's login, not saved in Orca")
  }
  if (signedOut) {
    return t('accounts.cliLogin.onHostSignedOut', 'Login on {{host}}, signed out', { host })
  }
  return saved === null
    ? t('accounts.cliLogin.onHostOnly', 'Login on {{host}}', { host })
    : saved
      ? t('accounts.cliLogin.onHostSaved', 'Login on {{host}}, also saved in Orca', { host })
      : t('accounts.cliLogin.onHost', 'Login on {{host}}, not saved in Orca', { host })
}
