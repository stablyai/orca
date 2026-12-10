// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { TelegramIcon } from '@/components/icons/TelegramIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '../../../../../shared/bot-types'
import {
  BOT_TELEGRAM_LINK_LIMIT,
  type ConnectorTelegramBotStatus,
  type ConnectorTelegramPairingStartResult
} from '../../../../../shared/connector-bot-telegram-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectorSetupHeader, SignedInAs } from '../connector-connect-parts'
import { BotTelegramQrFrame } from './BotTelegramQrFrame'
import { formatTelegramOwnerLabel, telegramBotOpenUrl } from './telegram-setup-step'

export const TELEGRAM_BRAND = { id: 'telegram', Icon: TelegramIcon }

export function TelegramQrStep(p: {
  botName: string
  pairing: ConnectorTelegramPairingStartResult | null
  expired: boolean
  error: string | null
  countdown: string | null
  onRetry: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deepLink = p.pairing?.deepLink ?? null
  const activeLink = p.expired ? '' : (deepLink ?? '')
  return (
    <>
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        title={t('bots.telegram.setup.title', 'Connect {{name}} to Telegram', { name: p.botName })}
        intro=""
      />
      <div className="flex flex-col items-center gap-3.5 px-3 pt-1.5 pb-1 text-center">
        <BotTelegramQrFrame
          value={activeLink || null}
          label={t('bots.telegram.setup.qrAria', 'QR code to connect {{name}} to Telegram', {
            name: p.botName
          })}
        />
        <div className="flex max-w-[340px] flex-col items-center gap-1.5">
          <p className="text-[13px] leading-relaxed text-foreground/90">
            {t('bots.telegram.setup.qrLead', 'Scan with your phone, or open it in Telegram.')}
          </p>
          {p.error ? (
            <p role="status" className="text-xs text-destructive">
              {p.error === 'signed_out'
                ? t(
                    'bots.telegram.setup.signedOutError',
                    'Sign in to Orca Cloud to connect Telegram.'
                  )
                : p.error === BOT_TELEGRAM_LINK_LIMIT
                  ? t(
                      'bots.telegram.setup.linkLimitError',
                      '{{name}} already has {{count}} Telegram bots. Remove one, then try again.',
                      { name: p.botName, count: BOT_MAX_CONNECTOR_WORKSPACES }
                    )
                  : p.pairing
                    ? t(
                        'bots.telegram.setup.connectError',
                        "Couldn't finish connecting to Telegram. Check your connection and try again."
                      )
                    : t(
                        'bots.telegram.setup.startError',
                        "Couldn't start Telegram setup. Check your connection and try again."
                      )}{' '}
              <Button type="button" variant="link" size="inlineText" onClick={p.onRetry}>
                {t('bots.telegram.setup.tryAgain', 'Try again')}
              </Button>
            </p>
          ) : p.expired ? (
            <p
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <span>{t('bots.telegram.setup.linkExpired', 'Link expired.')}</span>
              <Button type="button" variant="link" size="inlineText" onClick={p.onRetry}>
                {t('bots.telegram.setup.tryAgain', 'Try again')}
              </Button>
            </p>
          ) : (
            <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              <span>
                {p.countdown
                  ? t(
                      'bots.telegram.setup.waitingCountdown',
                      'Waiting for Telegram · expires in {{time}}',
                      { time: p.countdown }
                    )
                  : t('bots.telegram.setup.waiting', 'Waiting for Telegram…')}
              </span>
            </p>
          )}
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.telegram.setup.close', 'Close')}
        </Button>
        <div className="inline-flex items-center gap-1.5">
          <CopyTextButton
            text={activeLink}
            label={t('bots.telegram.setup.copyLink', 'Copy link')}
            variant="outline"
            size="icon"
          />
          <Button
            type="button"
            variant="outline"
            disabled={!activeLink}
            onClick={() => activeLink && openAppHttpLink(activeLink, { destination: 'system' })}
          >
            {t('bots.telegram.setup.openTelegram', 'Open in Telegram')}
            <ExternalLink className="size-3.5" />
          </Button>
        </div>
      </DialogFooter>
    </>
  )
}

export function TelegramWebhookStep(p: {
  botName: string
  webhookUrl: string
  error: string | null
  busy: boolean
  onConfirm: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        title={t('bots.telegram.setup.webhookTitle', 'Disconnect existing webhook?')}
        intro=""
      />
      <p className="text-sm text-muted-foreground">
        {t(
          'bots.telegram.setup.webhookBody',
          'This Telegram bot already delivers updates to {{url}}. Disconnect that webhook to connect it to {{name}}?',
          { url: p.webhookUrl, name: p.botName }
        )}
      </p>
      {p.error ? (
        <p role="status" className="text-xs text-destructive">
          {t(
            'bots.telegram.setup.webhookError',
            "Couldn't disconnect the existing webhook. Check your connection and try again."
          )}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={p.busy} onClick={p.onClose}>
          {t('bots.telegram.setup.cancel', 'Cancel')}
        </Button>
        <Button type="button" disabled={p.busy} onClick={p.onConfirm}>
          {t('bots.telegram.setup.disconnectWebhook', 'Disconnect webhook & connect')}
        </Button>
      </DialogFooter>
    </>
  )
}

export function TelegramConnectedStep(p: {
  botName: string
  status: ConnectorTelegramBotStatus
  busy: boolean
  onNotYou: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        done
        title={t('bots.telegram.setup.connectedTitle', '{{name}} is on Telegram', {
          name: p.botName
        })}
        intro=""
        line={
          <SignedInAs
            who={formatTelegramOwnerLabel(p.status)}
            onNotYou={p.onNotYou}
            disabled={p.busy}
          />
        }
      />
      {p.status.canReadAllGroupMessages === false ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          <BotHowToAsk
            text={t(
              'bots.telegram.setup.privacyHint',
              'For groups, turn off Group Privacy in <code>@BotFather</code> (<code>/setprivacy</code>) or make {{name}} a group admin.',
              { name: p.botName, ...HOW_TO_ASK_ESCAPED }
            )}
          />
        </p>
      ) : null}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            openAppHttpLink(telegramBotOpenUrl(p.status.botUsername), { destination: 'system' })
          }
        >
          {t('bots.telegram.setup.openTelegram', 'Open in Telegram')}
          <ExternalLink className="size-3.5" />
        </Button>
        <Button type="button" autoFocus onClick={p.onClose}>
          {t('bots.telegram.setup.done', 'Done')}
        </Button>
      </DialogFooter>
    </>
  )
}
