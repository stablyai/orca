import type { Translate } from '@/i18n/use-translate'
import { cliLoginIsSaved } from './add-cli-login'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

/** Says whose login the CLI's own one is, and whether Orca keeps it too. */
export function cliLoginHint(
  provider: 'claude' | 'codex',
  model: AccountsPaneSectionModel,
  signedOut: boolean,
  t: Translate
): string {
  const host = model.accountRuntimeSentenceLabel
  // The saved accounts are compared with the host's login, never a WSL distro's.
  const onHost = model.accountRuntime.runtime === 'host'
  const saved = onHost && cliLoginIsSaved(provider, model)
  if (onHost && !model.isRemoteAccountScope) {
    return signedOut
      ? t('accounts.cliLogin.hereSignedOut', "This machine's login, signed out")
      : saved
        ? t('accounts.cliLogin.hereSaved', "This machine's login, also saved in Orca")
        : t('accounts.cliLogin.here', "This machine's login, not saved in Orca")
  }
  return signedOut
    ? t('accounts.cliLogin.onHostSignedOut', 'Login on {{host}}, signed out', { host })
    : saved
      ? t('accounts.cliLogin.onHostSaved', 'Login on {{host}}, also saved in Orca', { host })
      : t('accounts.cliLogin.onHost', 'Login on {{host}}, not saved in Orca', { host })
}
