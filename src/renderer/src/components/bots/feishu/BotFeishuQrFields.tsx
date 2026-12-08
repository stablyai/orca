// @protected-copy scope=file
import { useEffect, useState } from 'react'
import QRCodeBrowser from 'qrcode/lib/browser'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { FeishuQrErrorCode } from '../../../../../shared/bots/feishu-local'

export type FeishuQrView =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'waiting'; authUrl: string; expireIn: number | null }
  | { kind: 'replaced' }
  | { kind: 'error'; error: FeishuQrErrorCode; appId?: string }

const ERROR_COPY: Record<FeishuQrErrorCode, readonly [string, string]> = {
  denied: ['bots.feishu.qrErrorDenied', 'Authorization was cancelled in Feishu.'],
  expired: ['bots.feishu.qrErrorExpired', 'The QR code expired. Generate a new QR code.'],
  timeout: [
    'bots.feishu.qrErrorTimeout',
    'Feishu did not return a QR code. Check the network and try again.'
  ],
  tls: [
    'bots.feishu.qrErrorTls',
    'This network intercepts Feishu’s sign-in domain and its certificate is not trusted. Continue only if this is a network your organization manages and you can verify the root certificate with your administrator. Otherwise switch to a trusted network or use App credentials instead.'
  ],
  lark: [
    'bots.feishu.qrErrorLark',
    'That account is on Lark (international). This connector needs a Feishu tenant.'
  ],
  'save-failed': [
    'bots.feishu.qrErrorSave',
    'The app was created, but Orca could not save its credentials and will not retry automatically. Open the Feishu developer console, copy the app secret, and connect with App credentials instead. Scanning again will create another app.'
  ],
  'already-connected': [
    'bots.feishu.qrErrorAlready',
    'This app is already connected to another bot on this host. Its Feishu developer configuration may already have been updated; disconnect the other connection first.'
  ],
  cancelled: ['bots.feishu.qrErrorCancelled', 'Authorization was cancelled.'],
  unknown: ['bots.feishu.qrErrorUnknown', 'Could not create the app. Try again.']
}

function qrErrorText(t: Translate, error: FeishuQrErrorCode): string {
  const [key, fallback] = ERROR_COPY[error]
  return t(key, fallback)
}

function useQrImage(url: string | null): { dataUrl: string | null; failed: boolean } {
  const [rendered, setRendered] = useState<{
    url: string
    dataUrl: string | null
    failed: boolean
  } | null>(null)
  useEffect(() => {
    if (!url) {
      return
    }
    let alive = true
    setRendered({ url, dataUrl: null, failed: false })
    void QRCodeBrowser.toDataURL(url, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 232
    })
      .then((dataUrl) => {
        if (alive) {
          setRendered({ url, dataUrl, failed: false })
        }
      })
      .catch(() => {
        if (alive) {
          setRendered({ url, dataUrl: null, failed: true })
        }
      })
    return () => {
      alive = false
    }
  }, [url])
  if (rendered?.url !== url) {
    return { dataUrl: null, failed: false }
  }
  return { dataUrl: rendered.dataUrl, failed: rendered.failed }
}

export function BotFeishuQrFields({
  view,
  disabled,
  onShow,
  onOpen,
  onOpenApp,
  onCancel,
  onRetry
}: {
  view: FeishuQrView
  disabled: boolean
  onShow: () => void
  onOpen: (url: string) => void
  onOpenApp: (appId: string) => void
  onCancel: () => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const qr = useQrImage(view.kind === 'waiting' ? view.authUrl : null)
  const minutes =
    view.kind === 'waiting' && view.expireIn ? Math.max(1, Math.ceil(view.expireIn / 60)) : null

  return (
    <div className="grid gap-3">
      {view.kind === 'idle' || view.kind === 'starting' ? (
        <div>
          <Button size="sm" disabled={disabled || view.kind === 'starting'} onClick={onShow}>
            {t('bots.feishu.qrShow', 'Show QR code')}
          </Button>
        </div>
      ) : null}
      {view.kind === 'waiting' ? (
        <div className="grid justify-items-center gap-2 rounded-md border p-3">
          {qr.dataUrl ? (
            <img
              src={qr.dataUrl}
              width={232}
              height={232}
              alt={t('bots.feishu.qrAlt', 'Feishu authorization QR code')}
            />
          ) : null}
          {qr.failed ? (
            <div className="grid w-full gap-1.5">
              <p className="text-xs text-muted-foreground">
                {t(
                  'bots.feishu.qrRenderFailed',
                  'The QR code could not be drawn. Copy the authorization link instead.'
                )}
              </p>
              <Textarea
                variant="code"
                readOnly
                rows={3}
                value={view.authUrl}
                aria-label={t('bots.feishu.qrLink', 'Authorization link')}
                className="select-all break-all"
                onFocus={(event) => event.currentTarget.select()}
              />
            </div>
          ) : null}
          <p className="text-sm">
            {t(
              'bots.feishu.qrWaiting',
              'Scan the QR code with Feishu and confirm the authorization on your phone.'
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.feishu.qrScanWarning',
              'Only scan it yourself; do not share the QR code or authorization link.'
            )}
          </p>
          {minutes !== null ? (
            <p className="text-xs text-muted-foreground">
              {t('bots.feishu.qrExpiry', 'This code expires in about {{minutes}} minutes.', {
                minutes
              })}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onOpen(view.authUrl)}>
              {t('bots.feishu.qrOpen', 'Open authorization page')}
            </Button>
            <Button size="sm" variant="outline" onClick={onRetry}>
              {t('bots.feishu.qrRefresh', 'Refresh QR code')}
            </Button>
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {t('bots.feishu.qrCancel', 'Cancel authorization')}
            </Button>
          </div>
        </div>
      ) : null}
      {view.kind === 'replaced' ? (
        <div className="grid gap-2">
          <p role="alert" className="text-xs text-destructive">
            {t(
              'bots.feishu.qrReplaced',
              'Only one Feishu QR code can be active at a time; this scan was replaced by another bot’s setup. Generate a new QR code to continue.'
            )}
          </p>
          <div>
            <Button size="sm" disabled={disabled} onClick={onShow}>
              {t('bots.feishu.qrShow', 'Show QR code')}
            </Button>
          </div>
        </div>
      ) : null}
      {view.kind === 'error' ? (
        <div className="grid gap-2">
          <p role="alert" className="text-xs text-destructive">
            {qrErrorText(t, view.error)}
          </p>
          {view.error === 'save-failed' ? (
            view.appId ? (
              <div className="grid gap-2">
                <p className="text-xs text-muted-foreground">
                  {`${t('bots.feishu.appId', 'App ID')}: `}
                  <code className="select-all">{view.appId}</code>
                </p>
                <div>
                  <Button size="sm" onClick={() => onOpenApp(view.appId!)}>
                    {t('bots.feishu.openAppConsole', 'Open app console')}
                  </Button>
                </div>
              </div>
            ) : null
          ) : (
            <div>
              <Button size="sm" disabled={disabled} onClick={onRetry}>
                {view.error === 'expired'
                  ? t('bots.feishu.qrNewCode', 'Generate new QR code')
                  : t('bots.feishu.qrRetry', 'Try again')}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
