import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserBrandIcon } from '../../import/BrowserBrandIcon'
import type { BrowserSignInImportOffer } from '../../../../../../shared/browser/cookies/browser-sign-in-import-offer'

export type BrowserSignInImportBannerPhase =
  | { kind: 'offer' }
  | { kind: 'importing'; showSpinner: boolean }
  | { kind: 'failed'; reason: string }

/** Offers one site's login from another browser on this computer, under the page's toolbar. */
export function BrowserSignInImportBanner({
  offer,
  phase,
  onImport,
  onNever,
  onDismiss
}: {
  offer: BrowserSignInImportOffer
  phase: BrowserSignInImportBannerPhase
  onImport: () => void
  onNever: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { site, source } = offer
  const busy = phase.kind === 'importing'
  const title = t('browser.signInImport.title', 'Signed in to {{site}} in {{browser}}?', {
    site,
    browser: source.browserLabel
  })
  const detail =
    phase.kind === 'failed'
      ? phase.reason
      : t(
          'browser.signInImport.detail',
          'Import {{site}} cookies from {{browser}} ({{profile}}) to use that login here. Other sites stay as they are.',
          { site, browser: source.browserLabel, profile: source.profileName }
        )
  return (
    // Why pl-3/pr-2: the icon aligns with the toolbar's back button, the × with its trailing edge.
    <div
      role="status"
      data-browser-sign-in-import-banner="true"
      className="@container border-b border-border/60 bg-background py-2 pl-3 pr-2 text-[13px] text-foreground"
    >
      <div className="flex items-start gap-2 @[660px]:items-center">
        <BrowserBrandIcon family={source.browserFamily} className="mt-0.5 @[660px]:mt-0" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-[180px] flex-1">
            <div className="truncate font-medium leading-[18px]" title={title}>
              {title}
            </div>
            <div
              className={`mt-0.5 text-xs leading-4 wrap-anywhere ${
                phase.kind === 'failed' ? 'text-destructive' : 'text-muted-foreground'
              }`}
            >
              {detail}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs-notice"
              variant="ghost-muted"
              className="shrink-0"
              disabled={busy}
              onClick={onNever}
            >
              {t('browser.signInImport.never', 'Don’t ask for this site')}
            </Button>
            <Button
              type="button"
              size="xs-notice"
              variant={phase.kind === 'failed' ? 'outline' : 'default'}
              className="shrink-0"
              disabled={busy}
              onClick={onImport}
            >
              {phase.kind === 'importing' && phase.showSpinner ? (
                <>
                  <LoadingSpinner className="size-3" />
                  {t('browser.signInImport.importing', 'Importing…')}
                </>
              ) : phase.kind === 'failed' ? (
                t('browser.signInImport.retry', 'Try again')
              ) : (
                t('browser.signInImport.import', 'Import from {{browser}}', {
                  browser: source.browserLabel
                })
              )}
            </Button>
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="muted-field-icon"
          className="-mt-0.5 shrink-0 @[660px]:mt-0"
          disabled={busy}
          onClick={onDismiss}
          aria-label={t('browser.signInImport.notNow', 'Not now')}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
