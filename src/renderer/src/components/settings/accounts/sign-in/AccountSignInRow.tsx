import { useRef, type ReactNode } from 'react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { ExternalLink, UserRoundPlus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { AccountRowActionButton } from '../provider-account-list'

function Step({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted-foreground">
      {children}
    </span>
  )
}

export function AccountSignInRow({
  title,
  url,
  copyUrl,
  onCancel,
  onLinkUsed,
  onLinkCopied,
  codeForm,
  codeStepTitle,
  verifying = false,
  cancelDisabled = false
}: {
  title: string
  url: string | null
  /** Link placed on the clipboard by Copy; defaults to `url`. */
  copyUrl?: string | null
  onCancel: () => void
  onLinkUsed?: () => void
  onLinkCopied?: () => void
  codeForm?: ReactNode
  codeStepTitle?: string
  verifying?: boolean
  cancelDisabled?: boolean
}) {
  const t = useTranslate()
  const row = useRef<HTMLDivElement>(null)
  const open = () => {
    if (!url) {
      return
    }
    onLinkUsed?.()
    openAppHttpLink(url, { destination: 'system' })
  }
  const clipboardText = copyUrl !== undefined ? (copyUrl ?? '') : (url ?? '')
  return (
    <div
      ref={row}
      data-account-sign-in=""
      className="@container/sign-in mb-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5"
    >
      <div className="relative grid min-h-18 items-center gap-x-3 gap-y-2 @min-[26rem]/sign-in:grid-cols-[minmax(0,1fr)_auto] @min-[26rem]/sign-in:pr-9">
        <div className="min-w-0 space-y-1 pr-8 @min-[26rem]/sign-in:pr-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            {codeForm ? <Step>1</Step> : <UserRoundPlus className="size-4 shrink-0" />}
            {title}
          </div>
          {!codeForm && (
            <p className="text-xs text-muted-foreground">
              {t(
                'accounts.directory.approveAccess',
                'Orca adds the account after you approve access.'
              )}
            </p>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <Button size="menu" className="min-w-0 flex-1" disabled={!url} onClick={open}>
            {url || verifying ? (
              <ExternalLink className="size-3.5" />
            ) : (
              <LoadingSpinner className="size-3.5" />
            )}
            <span className="truncate">{t('accounts.directory.openBrowser', 'Open browser')}</span>
          </Button>
          <CopyTextButton
            variant="outline"
            size="icon-sm"
            text={clipboardText}
            label={t('accounts.antigravity.chatCopyLink', 'Copy sign-in link')}
            onCopied={() => {
              onLinkCopied?.()
              // A slow clipboard write can finish after the user has moved to another control.
              if (row.current?.matches(':focus-within')) {
                onLinkUsed?.()
              }
            }}
          />
        </div>
        <AccountRowActionButton
          className={
            codeForm
              ? 'absolute -right-1 -top-1 size-8 @min-[26rem]/sign-in:top-0'
              : 'absolute -right-1 top-0 size-8 @min-[26rem]/sign-in:top-1/2 @min-[26rem]/sign-in:-translate-y-1/2'
          }
          icon={<X className="size-4" />}
          label={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
          disabled={cancelDisabled}
          onClick={onCancel}
        />
        {codeForm && (
          <>
            <div className="flex items-center gap-2 text-sm font-medium">
              <Step>2</Step>
              {codeStepTitle ?? t('accounts.directory.googleCode', 'Enter the code from Google')}
            </div>
            {codeForm}
          </>
        )}
      </div>
      <span role="status" className="sr-only">
        {verifying
          ? t('accounts.antigravity.chatVerifying', 'Finishing sign-in…')
          : !url
            ? t('accounts.antigravity.chatStarting', 'Starting sign-in…')
            : null}
      </span>
    </div>
  )
}
