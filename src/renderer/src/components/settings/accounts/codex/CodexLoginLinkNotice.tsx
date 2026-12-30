import { useTranslate } from '@/i18n/use-translate'
import { AccountSignInRow } from '../sign-in/AccountSignInRow'
import { useCodexPendingLoginUrl } from './use-codex-pending-login-url'

/** Expose in-flight login links so users can finish in a different browser. */
export function CodexLoginLinkNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const url = useCodexPendingLoginUrl()
  if (!url) {
    return null
  }
  return (
    <AccountSignInRow
      renewal
      title={t('accounts.directory.signInCodex', 'Sign in with Codex')}
      url={url}
      onCancel={() => void window.api.codexAccounts.cancelPendingLogin()}
    />
  )
}
