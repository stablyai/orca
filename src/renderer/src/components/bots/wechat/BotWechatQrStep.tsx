// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { formatQrCountdown } from '../connector-qr-countdown'
import { ConnectorQrStep } from '../ConnectorQrStep'
import type { WechatQrError } from './use-wechat-qr-session'

export function BotWechatQrStep({
  qrUrl,
  remainingMs,
  expired,
  error,
  busy,
  verifyCodePending,
  pinRow,
  onRefresh,
  onManual,
  onClose
}: {
  qrUrl: string
  remainingMs: number
  expired: boolean
  error: WechatQrError | null
  busy: boolean
  /** The server asked for the phone WeChat's PIN; the dialog shows its own input row. */
  verifyCodePending: boolean
  /** The dialog's PIN input row, shown while the server waits for it. */
  pinRow?: React.ReactNode
  onRefresh: () => void
  onManual: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const dead = expired || error !== null
  const countdown = dead ? null : formatQrCountdown(remainingMs)
  const retry = (
    <Button type="button" variant="link" size="inlineText" disabled={busy} onClick={onRefresh}>
      {t('bots.wechat.setup.qrGetNew', 'Get a new code')}
    </Button>
  )
  const waiting = countdown
    ? t('bots.wechat.setup.qrWaitingCountdown', 'Waiting for scan · expires in {{time}}', {
        time: countdown
      })
    : t('bots.wechat.setup.qrWaiting', 'Waiting for scan…')
  const status = error ? (
    <p role="alert" className="text-xs text-destructive">
      {error === 'verify_code_blocked'
        ? t('bots.wechat.setup.qrVerifyBlocked', 'Too many wrong codes. Start a new one.')
        : error === 'binded_redirect'
          ? t('bots.wechat.setup.qrBoundRedirect', 'This bot is already bound. Remove it first.')
          : t('bots.wechat.setup.qrGeneric', 'Could not connect to WeChat.')}{' '}
      {retry}
    </p>
  ) : expired ? (
    <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span>{t('bots.wechat.setup.qrExpired', 'The code expired.')}</span>
      {retry}
    </p>
  ) : (
    <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 className="size-3 animate-spin" />
      <span>
        {verifyCodePending ? t('bots.wechat.setup.qrWaitingPin', 'Waiting for the PIN…') : waiting}
      </span>
    </p>
  )
  return (
    <ConnectorQrStep
      qrValue={qrUrl}
      qrLabel={t('bots.wechat.setup.qrLabel', 'Scan the QR code in WeChat')}
      inactive={dead}
      lead={t(
        'bots.wechat.setup.qrLead',
        'Scan with the WeChat app you want the bot to answer. It stays on this computer.'
      )}
      status={status}
      pinRow={verifyCodePending ? pinRow : undefined}
      alternative={{
        label: t('bots.wechat.setup.qrManual', 'Enter the token manually'),
        onClick: onManual
      }}
      activeLink={dead ? '' : qrUrl}
      openLabel={t('bots.wechat.setup.qrOpen', 'Open in browser')}
      onOpenLink={openAppHttpLink}
      copyLabel={t('bots.wechat.setup.qrCopy', 'Copy link')}
      closeLabel={t('bots.discord.setup.close', 'Close')}
      onClose={onClose}
    />
  )
}
