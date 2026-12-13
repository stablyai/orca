import { useId, useState } from 'react'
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

const SHORT_BROWSER_LABELS: Record<string, string> = {
  'Google Chrome': 'Chrome',
  'Microsoft Edge': 'Edge'
}

const TECHNICAL_ERROR_PATTERN =
  /(?:^|[\s(:])(?:~\/|\/[\w.-]+\/|[A-Za-z]:\\)|\b(?:E[A-Z]{2,}|SQLITE_[A-Z_]+)\b|\r|\n/
const MAX_INLINE_ERROR_LENGTH = 120
const MAX_SUMMARY_LENGTH = 100

/** Shortens verbose vendor-prefixed browser names for compact chrome copy. */
export function shortBrowserLabel(browserLabel: string): string {
  return SHORT_BROWSER_LABELS[browserLabel] ?? browserLabel
}

/** Splits raw/path-heavy or long import failures into a concise summary plus expandable details. */
export function summarizeFailureReason(
  reason: string,
  fallbackSummary: string
): { summary: string; details: string | null } {
  const trimmed = reason.trim()
  if (trimmed.length === 0) {
    return { summary: fallbackSummary, details: null }
  }
  if (trimmed.length <= MAX_INLINE_ERROR_LENGTH && !TECHNICAL_ERROR_PATTERN.test(trimmed)) {
    return { summary: trimmed, details: null }
  }

  const firstSentenceMatch = /^([^.!?\r\n]+[.!?])(?:\s|$)/.exec(trimmed)
  if (
    firstSentenceMatch &&
    firstSentenceMatch[1].length <= MAX_SUMMARY_LENGTH &&
    !TECHNICAL_ERROR_PATTERN.test(firstSentenceMatch[1])
  ) {
    return { summary: firstSentenceMatch[1], details: trimmed }
  }

  const techMatch = TECHNICAL_ERROR_PATTERN.exec(trimmed)
  if (techMatch && techMatch.index > 0) {
    const rawPrefix = trimmed.slice(0, techMatch.index)
    if (/:\s*$/.test(rawPrefix)) {
      const prefix = rawPrefix.replace(/:\s*$/, '').trim()
      if (prefix.length > 0 && prefix.length <= MAX_SUMMARY_LENGTH) {
        return {
          summary: /[.!?]$/.test(prefix) ? prefix : `${prefix}.`,
          details: trimmed
        }
      }
    }
  }

  return { summary: fallbackSummary, details: trimmed }
}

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
  const detailsId = useId()
  const [expandedReason, setExpandedReason] = useState<string | null>(null)
  const { site, source } = offer
  const busy = phase.kind === 'importing'
  const failed = phase.kind === 'failed'
  const browser = shortBrowserLabel(source.browserLabel)
  const title = t('browser.signInImport.title', 'Import {{site}} login from {{browser}}?', {
    site,
    browser
  })
  const sourceDetail = source.profileName
    ? `${source.browserLabel} · ${source.profileName}`
    : source.browserLabel
  const titleTooltip = `${title} (${sourceDetail})`
  const failure =
    phase.kind === 'failed'
      ? summarizeFailureReason(
          phase.reason,
          t('browser.signInImport.importFailed', 'Could not import login from {{browser}}.', {
            browser
          })
        )
      : null
  const detailsOpen = phase.kind === 'failed' && expandedReason === phase.reason

  return (
    // Why pl-3/pr-2: the icon aligns with the toolbar's back button, the × with its trailing edge.
    <div
      role="region"
      aria-label={t('browser.signInImport.bannerLabel', 'Browser login import')}
      data-browser-sign-in-import-banner="true"
      className={`@container border-b border-border/60 bg-background pl-3 pr-2 text-[13px] text-foreground ${
        failed ? 'py-2' : 'flex min-h-9 items-center py-1.5'
      }`}
    >
      <div className={`flex w-full items-start gap-2 ${failed ? '' : '@[470px]:items-center'}`}>
        <BrowserBrandIcon
          family={source.browserFamily}
          className={failed ? 'mt-0.5' : 'mt-0.5 @[470px]:mt-0'}
        />
        <div
          className={`flex min-w-0 flex-1 flex-wrap justify-between gap-x-2.5 gap-y-1.5 ${
            failed ? 'items-start' : 'items-center'
          }`}
        >
          <div className="min-w-[150px] flex-1">
            <div className="truncate font-medium leading-[18px]" title={titleTooltip}>
              {title}
            </div>
            {phase.kind === 'failed' && failure ? (
              <div role="alert" className="mt-0.5 text-xs leading-4 text-destructive">
                <span>{failure.summary}</span>
                {failure.details ? (
                  <>
                    <button
                      type="button"
                      aria-expanded={detailsOpen}
                      aria-controls={detailsId}
                      className="ml-1.5 cursor-pointer whitespace-nowrap rounded-xs text-[11.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      onClick={() =>
                        setExpandedReason((current) =>
                          current === phase.reason ? null : phase.reason
                        )
                      }
                    >
                      {detailsOpen
                        ? t('browser.signInImport.hideDetails', 'Hide details')
                        : t('browser.signInImport.showDetails', 'Show details')}
                    </button>
                    {detailsOpen ? (
                      <div
                        id={detailsId}
                        className="mt-1 rounded bg-destructive/10 px-1.5 py-1 font-mono text-[11px] leading-4 text-destructive wrap-anywhere"
                      >
                        {failure.details}
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs-notice"
              variant="ghost-muted"
              className="-ml-2.5 shrink-0 @[470px]:ml-0"
              disabled={busy}
              aria-label={t('browser.signInImport.never', 'Don’t ask for this site')}
              onClick={onNever}
            >
              {t('browser.signInImport.dontAsk', 'Don’t ask')}
            </Button>
            <Button
              type="button"
              size="xs-notice"
              variant={failed ? 'outline' : 'default'}
              className="shrink-0"
              disabled={busy}
              onClick={onImport}
            >
              {phase.kind === 'importing' && phase.showSpinner ? (
                <>
                  <LoadingSpinner className="size-3" />
                  <span role="status">{t('browser.signInImport.importing', 'Importing…')}</span>
                </>
              ) : failed ? (
                t('browser.signInImport.retry', 'Retry')
              ) : (
                t('browser.signInImport.importAction', 'Import')
              )}
            </Button>
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="muted-field-icon"
          className={failed ? '-mt-0.5 shrink-0' : '-mt-0.5 shrink-0 @[470px]:mt-0'}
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
