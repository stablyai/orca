// @protected-copy: drawn inside the security-surface setup dialog
import React, { useId, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import {
  isValidTelegramBotToken,
  TELEGRAM_NUMERIC_ID_PATTERN
} from '../../../../../shared/connector-bot-telegram-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { ConnectorSetupHeader } from '../connector-connect-parts'
import { TELEGRAM_BRAND } from './BotTelegramSetupSteps'

function tokenErrorCopy(error: string, t: ReturnType<typeof useTranslate>): string {
  if (error === 'invalid_token') {
    return t(
      'bots.telegram.setup.tokenInvalid',
      'That token does not match the BotFather format (<id>:<secret>).'
    )
  }
  if (error === 'unauthorized') {
    return t(
      'bots.telegram.setup.tokenUnauthorized',
      'Telegram rejected that token. Check it in @BotFather and try again.'
    )
  }
  return t(
    'bots.telegram.setup.connectError',
    "Couldn't finish connecting to Telegram. Check your connection and try again."
  )
}

export function TelegramTokenStep(p: {
  botName: string
  error: string | null
  busy: boolean
  onConnect: (input: { token: string; ownerUserId: string }) => void
  onEdit: () => void
  onBackToQr: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const tokenId = useId()
  const ownerId = useId()
  const [token, setToken] = useState('')
  const [ownerUserId, setOwnerUserId] = useState('')
  const trimmedToken = token.trim()
  const trimmedOwner = ownerUserId.trim()
  const tokenValid = isValidTelegramBotToken(trimmedToken)
  const ownerValid = TELEGRAM_NUMERIC_ID_PATTERN.test(trimmedOwner)
  const canSubmit = !p.busy && tokenValid && ownerValid

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault()
    if (!canSubmit) {
      return
    }
    p.onConnect({ token: trimmedToken, ownerUserId: trimmedOwner })
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <ConnectorSetupHeader
        connector={TELEGRAM_BRAND}
        title={t('bots.telegram.setup.tokenTitle', 'Connect {{name}} with a BotFather token', {
          name: p.botName
        })}
        intro=""
      />
      <p className="text-xs leading-relaxed text-muted-foreground">
        <BotHowToAsk
          text={t(
            'bots.telegram.setup.tokenIntro',
            'Create a bot with <code>@BotFather</code> and paste its token here. Orca connects directly from this host over long polling without Orca Cloud.',
            HOW_TO_ASK_ESCAPED
          )}
        />
      </p>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <label htmlFor={tokenId} className="block text-xs font-medium text-foreground">
            {t('bots.telegram.setup.tokenLabel', 'Bot token')}
          </label>
          <Input
            id={tokenId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={token}
            disabled={p.busy}
            aria-invalid={trimmedToken.length > 0 && !tokenValid}
            placeholder={t('bots.telegram.setup.tokenPlaceholder', '123456789:AAH...')}
            onChange={(e) => {
              setToken(e.target.value)
              p.onEdit()
            }}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={ownerId} className="block text-xs font-medium text-foreground">
            {t('bots.telegram.setup.ownerIdLabel', 'Your numeric Telegram user ID')}
          </label>
          <Input
            id={ownerId}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={ownerUserId}
            disabled={p.busy}
            aria-invalid={trimmedOwner.length > 0 && !ownerValid}
            placeholder={t('bots.telegram.setup.ownerIdPlaceholder', '123456789')}
            onChange={(e) => {
              setOwnerUserId(e.target.value)
              p.onEdit()
            }}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.telegram.setup.ownerIdHint',
              'Only you and people you add to Who can ask can message this bot.'
            )}
          </p>
        </div>
      </div>
      {p.error ? (
        <p role="status" className="text-xs text-destructive">
          {tokenErrorCopy(p.error, t)}
        </p>
      ) : null}
      <div className="flex items-center justify-between pt-1">
        <Button
          type="button"
          variant="link"
          size="inlineText"
          disabled={p.busy}
          onClick={p.onBackToQr}
        >
          {t('bots.telegram.setup.useOneTapInstead', 'Use one-tap QR setup instead')}
        </Button>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={p.busy} onClick={p.onClose}>
          {t('bots.telegram.setup.cancel', 'Cancel')}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.telegram.setup.connectAction', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}
