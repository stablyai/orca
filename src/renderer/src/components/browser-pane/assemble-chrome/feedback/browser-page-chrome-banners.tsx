import { useState } from 'react'
import { CircleCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { BrowserGuestGrabBanner } from '../../annotate/browser-guest-grab-banner'
import type { useBrowserGuestAnnotateTools } from '../../annotate/use-browser-guest-annotate-tools'
import { formatPermissionNotice, formatPopupNotice } from '../../navigate/browser-notices'
import type { BrowserResourceNotice } from '../../navigate/use-browser-page-resource-notices'
import { BrowserPagePasskeyBanner } from './BrowserPasskeyRequestBanner'
import {
  BrowserPageSignInImportBanner,
  type BrowserSignInImportDone
} from './BrowserPageSignInImportBanner'

const COUNT_FORMAT: Intl.NumberFormatOptions = {}

export function CookiesImportedBanner({
  count,
  fromSignIn,
  onReloadPage,
  onDismiss
}: {
  count: number
  /** The sign-in suggestion already reloaded the page, so there is no Reload. */
  fromSignIn?: { site: string; browserLabel: string }
  onReloadPage: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const countLabel = uiNumberFormat(COUNT_FORMAT, intlLocale).format(count)
  const message = fromSignIn
    ? t(
        'browser.signInImport.importedCount',
        'Imported {{countLabel}} {{site}} cookies from {{browser}}',
        {
          count,
          countLabel,
          site: fromSignIn.site,
          browser: fromSignIn.browserLabel,
          defaultValue_one: 'Imported {{countLabel}} {{site}} cookie from {{browser}}'
        }
      )
    : t('browser.cookieImport.notice.importedCount', 'Imported {{countLabel}} cookies', {
        count,
        countLabel,
        defaultValue_one: 'Imported {{countLabel}} cookie'
      })
  return (
    // Why pl-3/pr-2: the check centers on the toolbar's back button, the × on its close button.
    <div
      role="status"
      className="flex min-h-9 items-center gap-2 border-b border-border/60 bg-background pl-3 pr-2 text-[13px] text-foreground"
    >
      <CircleCheck className="size-4 shrink-0 text-status-success" aria-hidden />
      <span className="min-w-0 flex-1 truncate" title={message}>
        {message}
      </span>
      {fromSignIn ? null : (
        <Button
          size="xs-notice"
          className="shrink-0"
          onClick={() => {
            onReloadPage()
            onDismiss()
          }}
        >
          {t('browser.cookieImport.notice.reload', 'Reload')}
        </Button>
      )}
      <Button
        size="icon-xs"
        variant="muted-field-icon"
        className="shrink-0"
        onClick={onDismiss}
        aria-label={t('auto.components.browser.pane.BrowserPane.2fdca7df09', 'Dismiss')}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  )
}

export function BrowserPageChromeBanners({
  browserPageId,
  pageUrl,
  resolveOpenExternal,
  resourceNotice,
  setResourceNotice,
  onReloadPage,
  tools,
  worktreeId,
  signInImport,
  showGrabBanner = true
}: {
  browserPageId: string
  pageUrl: string
  resolveOpenExternal: (url: string) => (() => void) | null
  resourceNotice: BrowserResourceNotice | null
  setResourceNotice: (notice: string | null) => void
  onReloadPage: () => void
  tools: Pick<
    ReturnType<typeof useBrowserGuestAnnotateTools>,
    'grab' | 'grabAnnotations' | 'annotationSend'
  >
  worktreeId: string
  signInImport: {
    profileId: string | null
    onImported: (done: BrowserSignInImportDone) => void
  }
  showGrabBanner?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [lastNotice, setLastNotice] = useState<BrowserResourceNotice | null>(resourceNotice)
  if (resourceNotice !== null && resourceNotice !== lastNotice) {
    setLastNotice(resourceNotice)
  }
  const displayedNotice = resourceNotice ?? lastNotice
  const noticeText =
    displayedNotice === null || displayedNotice.kind === 'cookies-imported'
      ? null
      : displayedNotice.kind === 'permission-denied'
        ? formatPermissionNotice(displayedNotice.event, t)
        : displayedNotice.kind === 'popup'
          ? formatPopupNotice(displayedNotice.event, t)
          : displayedNotice.text
  return (
    <>
      <BrowserPagePasskeyBanner
        browserPageId={browserPageId}
        pageUrl={pageUrl}
        resolveOpenExternal={resolveOpenExternal}
      />
      <BrowserPageSignInImportBanner
        browserPageId={browserPageId}
        worktreeId={worktreeId}
        profileId={signInImport.profileId}
        onReloadPage={onReloadPage}
        onImported={signInImport.onImported}
      />
      <Collapse open={resourceNotice !== null}>
        {displayedNotice?.kind === 'cookies-imported' ? (
          <CookiesImportedBanner
            count={displayedNotice.count}
            fromSignIn={displayedNotice.fromSignIn}
            onReloadPage={onReloadPage}
            onDismiss={() => setResourceNotice(null)}
          />
        ) : noticeText !== null ? (
          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 wrap-anywhere">{noticeText}</span>
            <button
              type="button"
              onClick={() => setResourceNotice(null)}
              className="shrink-0 text-muted-foreground/60 hover:text-foreground"
              aria-label={t('auto.components.browser.pane.BrowserPane.2fdca7df09', 'Dismiss')}
            >
              ✕
            </button>
          </div>
        ) : null}
      </Collapse>
      {showGrabBanner ? (
        <Collapse open={tools.grab.state !== 'idle'}>
          <BrowserGuestGrabBanner tools={tools} worktreeId={worktreeId} />
        </Collapse>
      ) : null}
    </>
  )
}
