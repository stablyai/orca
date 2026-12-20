import { TriangleAlert } from 'lucide-react'
import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { InlineUsageSignInAction } from '../usage/InlineProviderUsage'

export function AccountCardSignedOut({
  accountLabel,
  isSigningIn,
  disabled,
  onSignIn
}: {
  accountLabel: string
  isSigningIn: boolean
  disabled: boolean
  onSignIn: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const message = t(
    'accounts.claude.usageSignInMessage',
    'This account needs you to sign in again.'
  )
  return (
    <div className="flex items-center justify-between gap-3">
      <div role="status" className="flex min-w-0 items-center gap-1.5" title={message}>
        <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-status-warning-text" />
        <span className="truncate text-[13px] font-medium">
          {t('auto.components.status.bar.StatusBar.signedOutAccounts', 'Signed out')}
        </span>
        <span className="sr-only">{message}</span>
      </div>
      <InlineUsageSignInAction
        accountLabel={accountLabel}
        isSigningIn={isSigningIn}
        disabled={disabled}
        onSignIn={onSignIn}
        showBusyLabel
        filled
      />
    </div>
  )
}
