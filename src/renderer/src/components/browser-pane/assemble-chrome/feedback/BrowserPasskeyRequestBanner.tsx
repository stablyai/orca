import { useState } from 'react'
import { ExternalLink, KeyRound, X } from 'lucide-react'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatBrowserPasskeyOriginLabel,
  resolveBrowserPasskeyExternalUrl
} from '../../../../../../shared/browser/prompts/browser-passkey-request'
import {
  clearBrowserPasskeyRequest,
  useBrowserPasskeyRequest
} from './browser-passkey-request-state'

export function BrowserPasskeyRequestBanner({
  origin,
  onCancelPasskey,
  onOpenExternal,
  onDismiss,
  cancelling = false,
  isMac = isMacUserAgent()
}: {
  origin: string
  onCancelPasskey: () => void
  onOpenExternal: (() => void) | null
  onDismiss: () => void
  cancelling?: boolean
  isMac?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = formatBrowserPasskeyOriginLabel(origin)
  const title = hostLabel
    ? t('browser.passkey.notice.titleWithHost', '{{host}} is waiting for a passkey', {
        host: hostLabel
      })
    : t('browser.passkey.notice.title', 'This page is waiting for a passkey')
  const detail = isMac
    ? t(
        'browser.passkey.notice.macosDetail',
        "Touch ID and iCloud Keychain aren't available in Orca's browser."
      )
    : t(
        'browser.passkey.notice.systemDetail',
        "System passkeys aren't available in Orca's browser."
      )

  const singleRowAlign = onOpenExternal ? '@[660px]:items-center' : '@[500px]:items-center'
  const singleRowResetMargin = onOpenExternal ? '@[660px]:mt-0' : '@[500px]:mt-0'

  return (
    // Why pl-3/pr-2: the key icon aligns with the toolbar's back button, the × with its trailing edge.
    <div
      role="status"
      data-browser-passkey-banner="true"
      className="@container border-b border-border/60 bg-background py-2 pl-3 pr-2 text-[13px] text-foreground"
    >
      <div className={`flex items-start gap-2 ${singleRowAlign}`}>
        <KeyRound
          className={`mt-0.5 size-4 shrink-0 text-status-warning ${singleRowResetMargin}`}
          aria-hidden
        />
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-[180px] flex-1">
            <div className="truncate font-medium leading-[18px]" title={title}>
              {title}
            </div>
            <div className="mt-0.5 text-xs leading-4 text-muted-foreground">{detail}</div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs-notice"
              variant="outline"
              className="shrink-0"
              disabled={cancelling}
              onClick={onCancelPasskey}
            >
              {t('browser.passkey.notice.cancel', 'Cancel passkey')}
            </Button>
            {onOpenExternal ? (
              <Button
                type="button"
                size="xs-notice"
                variant="default"
                className="shrink-0"
                onClick={onOpenExternal}
              >
                <ExternalLink className="size-3" aria-hidden />
                {t('browser.passkey.notice.openInBrowser', 'Open in browser')}
              </Button>
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="muted-field-icon"
          className={`-mt-0.5 shrink-0 ${singleRowResetMargin}`}
          onClick={onDismiss}
          aria-label={t('auto.components.browser.pane.BrowserPane.2fdca7df09', 'Dismiss')}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export function BrowserPagePasskeyBanner({
  browserPageId,
  pageUrl,
  resolveOpenExternal
}: {
  browserPageId: string
  pageUrl: string
  resolveOpenExternal: (url: string) => (() => void) | null
}): React.JSX.Element {
  const passkeyRequest = useBrowserPasskeyRequest(browserPageId)
  const [dismissedRequestId, setDismissedRequestId] = useState<number | null>(null)
  const [cancellingRequestId, setCancellingRequestId] = useState<number | null>(null)
  const visible = Boolean(passkeyRequest && dismissedRequestId !== passkeyRequest.requestId)
  const [lastRequest, setLastRequest] = useState(passkeyRequest)
  if (visible && passkeyRequest && passkeyRequest !== lastRequest) {
    setLastRequest(passkeyRequest)
  }
  const displayed = visible ? passkeyRequest : lastRequest
  const cancelling = displayed !== null && cancellingRequestId === displayed.requestId
  const targetUrl = displayed
    ? resolveBrowserPasskeyExternalUrl(pageUrl, displayed.origin)
    : pageUrl
  const onOpenExternal = displayed
    ? (resolveOpenExternal(targetUrl) ??
      (targetUrl !== pageUrl ? resolveOpenExternal(pageUrl) : null))
    : null
  const handleCancelPasskey = (): void => {
    if (!displayed) {
      return
    }
    const activeRequestId = displayed.requestId
    setCancellingRequestId(activeRequestId)
    void window.api.browser
      .cancelPasskeyRequest({ browserPageId, requestId: activeRequestId })
      .then((cancelled) => {
        if (!cancelled) {
          clearBrowserPasskeyRequest(browserPageId, activeRequestId)
        }
      })
      .catch(() => {})
      .finally(() => {
        setCancellingRequestId((current) => (current === activeRequestId ? null : current))
      })
  }

  return (
    <Collapse open={visible}>
      {displayed ? (
        <BrowserPasskeyRequestBanner
          origin={displayed.origin}
          cancelling={cancelling}
          onCancelPasskey={handleCancelPasskey}
          onOpenExternal={onOpenExternal}
          onDismiss={() => setDismissedRequestId(displayed.requestId)}
        />
      ) : null}
    </Collapse>
  )
}
