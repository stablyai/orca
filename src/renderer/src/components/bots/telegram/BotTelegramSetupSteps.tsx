// @protected-copy: drawn inside the security-surface setup dialog
import React, { useId, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { TelegramIcon } from '@/components/icons/TelegramIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { BOT_MAX_CONNECTOR_WORKSPACES } from '../../../../../shared/bot-types'
import {
  BOT_TELEGRAM_LINK_LIMIT,
  BOT_TELEGRAM_TOKEN_IN_USE,
  BOT_TELEGRAM_TOKEN_REJECTED,
  type ConnectorTelegramBotStatus,
  type ConnectorTelegramPairingStartResult
} from '../../../../../shared/connector-bot-telegram-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectorSetupHeader, SignedInAs } from '../connector-connect-parts'
import { ConnectorQrStep } from '../ConnectorQrStep'
import {
  formatTelegramOwnerLabel,
  telegramBotOpenUrl,
  telegramTokenNeedsEdit
} from './telegram-setup-step'

export const TELEGRAM_BRAND = { id: 'telegram', Icon: TelegramIcon }

export function TelegramQrStep(p: {
  botName: string
  pairing: ConnectorTelegramPairingStartResult | null
  expired: boolean
  error: string | null
  countdown: string | null
  onRetry: () => void
  onUseToken: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const deepLink = p.pairing?.deepLink ?? null
  const activeLink = p.expired ? '' : (deepLink ?? '')
  const inactive = p.expired || (!deepLink && Boolean(p.error))
  const status = p.error ? (
    <p role="status" className="text-xs text-destructive">
      {p.error === 'signed_out'
        ? t('bots.telegram.setup.signedOutError', 'Sign in to Orca Cloud to connect Telegram.')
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
    <p role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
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
  )
  return (
    <>
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        title={t('bots.telegram.setup.title', 'Connect {{name}} to Telegram', { name: p.botName })}
        intro=""
      />
<<<<<<< HEAD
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
                    'Sign in to Topo Cloud to connect Telegram.'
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
          <Button
            type="button"
            variant="link-underlined"
            size="inlineText"
            className="mt-2"
            onClick={p.onUseToken}
          >
            {t('bots.telegram.setup.useToken', 'Use a BotFather token instead')}
          </Button>
        </div>
      </div>
      <DialogFooter className="sm:justify-between">
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.telegram.setup.close', 'Close')}
        </Button>
        <ButtonGroup>
          <Button
            type="button"
            variant="outline"
            disabled={!activeLink}
            onClick={() => activeLink && openAppHttpLink(activeLink, { destination: 'system' })}
          >
            {t('bots.telegram.setup.openTelegram', 'Open in Telegram')}
            <ExternalLink className="size-3.5" />
          </Button>
          <CopyTextButton
            text={activeLink}
            label={t('bots.telegram.setup.copyLink', 'Copy link')}
            variant="outline"
            size="icon"
          />
        </ButtonGroup>
      </DialogFooter>
=======
      <ConnectorQrStep
        qrValue={deepLink}
        qrLabel={t('bots.telegram.setup.qrAria', 'QR code to connect {{name}} to Telegram', {
          name: p.botName
        })}
        inactive={inactive}
        lead={t('bots.telegram.setup.qrLead', 'Scan with your phone, or open it in Telegram.')}
        status={status}
        alternative={{
          label: t('bots.telegram.setup.useToken', 'Use a BotFather token instead'),
          onClick: p.onUseToken
        }}
        activeLink={activeLink}
        openLabel={t('bots.telegram.setup.openTelegram', 'Open in Telegram')}
        onOpenLink={(url) => openAppHttpLink(url, { destination: 'system' })}
        copyLabel={t('bots.telegram.setup.copyLink', 'Copy link')}
        closeLabel={t('bots.telegram.setup.close', 'Close')}
        onClose={p.onClose}
      />
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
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

const BOTFATHER_URL = 'https://t.me/BotFather?startapp'
const LINK_SLOT = '{link}'

export function TelegramTokenStep(p: {
  botName: string
  error: string | null
  busy: boolean
  onEdit: () => void
  onSubmit: (token: string) => void
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const [token, setToken] = useState('')
  const trimmed = token.trim()
  const [before, after] = t(
    'bots.telegram.setup.tokenLead',
    'Create a bot in {{link}} and paste its token.',
    { link: LINK_SLOT }
  ).split(LINK_SLOT)
  return (
    <>
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        title={t('bots.telegram.setup.title', 'Connect {{name}} to Telegram', { name: p.botName })}
        intro=""
      />
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (trimmed && !p.busy && !telegramTokenNeedsEdit(p.error)) {
            p.onSubmit(trimmed)
          }
        }}
      >
        <p className="text-sm text-muted-foreground">
          {before}
          <Button
            type="button"
            variant="link-underlined"
            size="inlineInherit"
            onClick={() => openAppHttpLink(BOTFATHER_URL, { destination: 'system' })}
          >
            @BotFather
          </Button>
          {after}
        </p>
        <div className="space-y-1.5">
          <Label htmlFor={inputId}>{t('bots.telegram.setup.tokenLabel', 'Bot token')}</Label>
          <Input
            id={inputId}
            autoFocus
            type="password"
            placeholder="123456789:ABC…"
            autoComplete="off"
            spellCheck={false}
            disabled={p.busy}
            value={token}
            aria-invalid={p.error !== null}
            onChange={(event) => {
              setToken(event.target.value)
              if (p.error) {
                p.onEdit()
              }
            }}
          />
          {p.error ? (
            <p role="status" className="text-xs text-destructive">
              {p.error === BOT_TELEGRAM_TOKEN_REJECTED
                ? t(
                    'bots.telegram.setup.tokenRejected',
                    "Telegram didn't accept that token. Copy it again from @BotFather."
                  )
                : p.error === BOT_TELEGRAM_TOKEN_IN_USE
                  ? t(
                      'bots.telegram.setup.tokenInUse',
                      'This bot is already running on another computer. Stop it there, or make a new bot with /newbot.'
                    )
                  : p.error === BOT_TELEGRAM_LINK_LIMIT
                    ? t(
                        'bots.telegram.setup.linkLimitError',
                        '{{name}} already has {{count}} Telegram bots. Remove one, then try again.',
                        { name: p.botName, count: BOT_MAX_CONNECTOR_WORKSPACES }
                      )
                    : t(
                        'bots.telegram.setup.connectError',
                        "Couldn't finish connecting to Telegram. Check your connection and try again."
                      )}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={p.busy} onClick={p.onBack}>
            {t('bots.telegram.setup.back', 'Back')}
          </Button>
          <Button type="submit" disabled={p.busy || !trimmed || telegramTokenNeedsEdit(p.error)}>
            {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {p.busy
              ? t('bots.telegram.setup.checking', 'Checking…')
              : t('bots.telegram.setup.connect', 'Connect')}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}

export function TelegramClaimStep(p: {
  botName: string
  botUsername: string
  code: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const handle = `@${p.botUsername.replace(/^@+/, '')}`
  return (
    <>
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        title={t('bots.telegram.setup.title', 'Connect {{name}} to Telegram', { name: p.botName })}
        intro=""
      />
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          {t('bots.telegram.setup.claimLead', 'Send this to {{bot}} in Telegram to finish:', {
            bot: handle
          })}
        </p>
        <div className="flex items-center gap-2 self-stretch rounded-md bg-muted py-1 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 truncate font-mono text-sm">{p.code}</code>
          <CopyTextButton
            text={p.code}
            label={t('bots.setup.copyHowToAsk', 'Copy {{text}}', { text: p.code })}
          />
        </div>
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={() =>
            openAppHttpLink(telegramBotOpenUrl(p.botUsername), { destination: 'system' })
          }
        >
          {t('bots.telegram.setup.openBot', 'Open {{bot}}', { bot: handle })}
          <ExternalLink className="size-3.5" />
        </Button>
        <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          <span>{t('bots.telegram.setup.claimWaiting', 'Waiting for your message…')}</span>
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.telegram.setup.close', 'Close')}
        </Button>
      </DialogFooter>
    </>
  )
}
