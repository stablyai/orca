import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { ExternalLink, UserRoundPlus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { AccountRowActionButton } from '../provider-account-list'

export function AccountSignInRow({
  title,
  url,
  onCancel,
  renewal = false
}: {
  title: string
  url: string | null
  onCancel: () => void
  renewal?: boolean
}) {
  const t = useTranslate()
  const open = () => {
    if (!url) {
      return
    }
    openAppHttpLink(url, { destination: 'system' })
  }
  return (
    <div
      data-account-sign-in=""
      className="@container/sign-in mb-3 rounded-lg border border-border bg-muted/30 px-3.5 py-3"
    >
      <div className="relative grid items-center gap-x-3 gap-y-2.5 @min-[26rem]/sign-in:grid-cols-[minmax(0,1fr)_auto] @min-[26rem]/sign-in:pr-9">
        <div className="min-w-0 space-y-1 pr-8 @min-[26rem]/sign-in:pr-0">
          <div className={cn('flex items-center gap-2 text-sm font-medium', renewal && 'min-h-8')}>
            {!renewal && <UserRoundPlus className="size-4 shrink-0" />}
            {title}
          </div>
          {!renewal && (
            <p className="text-xs text-muted-foreground">
              {t(
                'accounts.directory.approveAccess',
                'Orca adds the account after you approve access.'
              )}
            </p>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 @min-[26rem]/sign-in:justify-end">
          <Button
            size="menu"
            className="min-w-0 flex-1 @min-[26rem]/sign-in:flex-none"
            disabled={!url}
            onClick={open}
          >
            {url ? <ExternalLink className="size-3.5" /> : <LoadingSpinner className="size-3.5" />}
            <span className="truncate">{t('accounts.directory.openBrowser', 'Open browser')}</span>
          </Button>
          <CopyTextButton
            variant="ghost-muted"
            size="icon-sm"
            text={url ?? ''}
            label={t('accounts.antigravity.chatCopyLink', 'Copy sign-in link')}
          />
        </div>
        <AccountRowActionButton
          className="absolute -right-1 top-0 size-8 @min-[26rem]/sign-in:top-1/2 @min-[26rem]/sign-in:-translate-y-1/2"
          icon={<X className="size-4" />}
          label={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
          onClick={onCancel}
        />
      </div>
      <span role="status" className="sr-only">
        {url ? null : t('accounts.antigravity.chatStarting', 'Starting sign-in…')}
      </span>
    </div>
  )
}
