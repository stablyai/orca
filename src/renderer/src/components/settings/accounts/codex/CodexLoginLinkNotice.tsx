import { useTranslate } from '@/i18n/use-translate'
import { AccountSignInRow } from '../sign-in/AccountSignInRow'

/** Expose in-flight login links so users can finish in a different browser. */
export function CodexLoginLinkNotice({ url }: { url: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <AccountSignInRow
      renewal
      service="Codex"
      title={t('accounts.directory.signInCodex', 'Sign in with Codex')}
      url={url}
      onCancel={() => void window.api.codexAccounts.cancelPendingLogin()}
    />
  )
}
