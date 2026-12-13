import { Eye } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { AccountCard } from '../account-card'

/** agy holds a login these rows haven't read: one in the keychain not yet shown (`onShow`), or
 *  the one `agy login` keeps apart, which agy refuses Orca's own sign-in over. */
export function AntigravityAgySignedInCard({
  error,
  note,
  busy,
  onShow
}: {
  error: React.ReactNode
  note?: React.ReactNode
  busy?: boolean
  onShow?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const primaryDetail = error ?? (
    <span className="min-w-0">
      {onShow
        ? t(
            'accounts.antigravity.unreadDetail',
            'Show the account to see which one. macOS may ask you to allow keychain access.'
          )
        : t(
            'accounts.antigravity.unifiedLoginDetail',
            'Run agy login in a terminal to change accounts.'
          )}
    </span>
  )
  return (
    <AccountCard
      title={t('accounts.antigravity.signedInUnread', 'agy is signed in')}
      detail={
        note ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            {primaryDetail}
            {note}
          </span>
        ) : (
          primaryDetail
        )
      }
      actions={
        onShow ? (
          <Button size="xs" variant="ghost-muted" disabled={busy} onClick={onShow}>
            <Eye />
            {t('accounts.antigravity.showAccount', 'Show account')}
          </Button>
        ) : undefined
      }
    />
  )
}
