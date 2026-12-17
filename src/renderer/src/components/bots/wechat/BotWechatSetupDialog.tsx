// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { WechatIcon } from '@/components/icons/WechatIcon'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botWechatCalls } from '@/lib/bot-wechat-calls'
import { refreshBotWechat } from '@/lib/bot-wechat-state'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_WECHAT_TOKEN_REJECTED } from '../../../../../shared/connector-bot-wechat-contract'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { botErrorMessage } from '../bot-presentation'
import { BotWechatQrStep } from './BotWechatQrStep'
import { useWechatQrSession } from './use-wechat-qr-session'

const WECHAT = { id: 'wechat', Icon: WechatIcon } as const

type Mode = 'qr' | 'manual'

export function BotWechatSetupDialog({
  bot,
  open,
  onOpenChange,
  replaceWechatBotId
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Update credentials in place for an existing WeChat bot without removing it first. */
  replaceWechatBotId?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [mode, setMode] = useState<Mode>('qr')
  const [token, setToken] = useState('')
  const [ownerUserId, setOwnerUserId] = useState('')
  const [ownerName, setOwnerName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const aside = useSetupStepAside()
  const calls = botWechatCalls(bot.hostId)

  const onConnected = useCallback(async () => {
    await refreshBotHost(bot.hostId)
    refreshBotWechat(bot.hostId)
    onOpenChange(false)
  }, [bot.hostId, onOpenChange])

  const qr = useWechatQrSession(bot, open, () => void onConnected(), replaceWechatBotId)
  const connect = async (): Promise<void> => {
    const trimmedToken = token.trim()
    const trimmedOwner = ownerUserId.trim()
    if (!trimmedToken || !trimmedOwner) {
      setError(t('bots.wechat.setup.needFields', "Paste the token and the owner's WeChat id."))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await calls.connectToken({
        botId: bot.id,
        token: trimmedToken,
        ownerUserId: trimmedOwner,
        ...(ownerName.trim() ? { ownerName: ownerName.trim() } : {}),
        ...(replaceWechatBotId ? { replaceWechatBotId } : {})
      })
      if (!result.ok) {
        setError(botErrorMessage(result.error))
        return
      }
      if (result.value.error) {
        setError(
          result.value.error === BOT_WECHAT_TOKEN_REJECTED
            ? t('bots.wechat.setup.tokenRejected', 'WeChat rejected that token.')
            : botErrorMessage(result.value.error)
        )
        return
      }
      await refreshBotHost(bot.hostId)
      refreshBotWechat(bot.hostId)
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={onOpenChange}
      aside={aside}
      connector={WECHAT}
      service="WeChat"
      botName={bot.name}
      waiting={busy || qr.phase === 'idle'}
    >
      {mode === 'qr' ? (
        <div className="space-y-2">
          {qr.qrUrl ? (
            <BotWechatQrStep
              qrUrl={qr.qrUrl}
              remainingMs={qr.remainingMs}
              expired={qr.expired}
              error={qr.error}
              busy={busy}
              verifyCodePending={qr.phase === 'verify'}
              pinRow={
                qr.phase === 'verify' ? (
                  <>
                    <div className="mt-2 flex items-center gap-2">
                      <Input
                        value={qr.verifyCode}
                        onChange={(event) => qr.setVerifyCode(event.target.value)}
                        className="h-8 w-36 text-center"
                        placeholder={t('bots.wechat.setup.qrPinPlaceholder', 'PIN')}
                        inputMode="numeric"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!qr.verifyCode.trim() || busy}
                        onClick={() => void qr.submitVerifyCode()}
                      >
                        {t('bots.wechat.setup.qrPinSubmit', 'Continue')}
                      </Button>
                    </div>
                    {qr.verifyCodeError ? (
                      <p className="text-xs text-destructive">{qr.verifyCodeError}</p>
                    ) : null}
                  </>
                ) : undefined
              }
              onRefresh={() => void qr.start().catch(() => {})}
              onManual={() => setMode('manual')}
              onClose={() => onOpenChange(false)}
            />
          ) : qr.error ? (
            <div className="space-y-2">
              <p className="text-xs text-destructive">
                {t('bots.wechat.setup.qrStartFailed', 'The QR code could not be prepared.')}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void qr.start().catch(() => {})}
                >
                  {t('bots.wechat.setup.qrRetry', 'Try again')}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setMode('manual')}>
                  {t('bots.wechat.setup.manualToken', 'Paste token')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex h-48 items-center justify-center text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span className="ml-2">
                {t('bots.wechat.setup.qrLoading', 'Preparing the QR code…')}
              </span>
            </div>
          )}
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t(
              'bots.wechat.setup.hint',
              'Paste the iLink bot token, then the WeChat user id it should answer. Both stay on this computer.'
            )}
          </p>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="wechat-token">
              {t('bots.wechat.setup.token', 'Bot token')}
            </label>
            <Input
              id="wechat-token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder={t('bots.wechat.setup.tokenPlaceholder', '<botUserId>@im.bot:<secret>')}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="wechat-owner-id">
              {t('bots.wechat.setup.ownerId', 'Owner WeChat user id')}
            </label>
            <Input
              id="wechat-owner-id"
              autoComplete="off"
              value={ownerUserId}
              onChange={(event) => setOwnerUserId(event.target.value)}
              placeholder={t('bots.wechat.setup.ownerIdPlaceholder', '<ownerUserId>@im.wechat')}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor="wechat-owner-name">
              {t('bots.wechat.setup.ownerName', 'Owner name (optional)')}
            </label>
            <Input
              id="wechat-owner-name"
              autoComplete="off"
              value={ownerName}
              onChange={(event) => setOwnerName(event.target.value)}
            />
          </div>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button
              variant="link-muted"
              size="inlineText"
              onClick={() => {
                setMode('qr')
              }}
            >
              {t('bots.wechat.setup.qrBack', 'Scan instead')}
            </Button>
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
              {t('bots.wechat.setup.cancel', 'Cancel')}
            </Button>
            <Button onClick={() => void connect()} disabled={busy}>
              {busy
                ? t('bots.wechat.setup.connecting', 'Connecting…')
                : t('bots.wechat.setup.connect', 'Connect')}
            </Button>
          </div>
        </div>
      )}
    </ConnectorSetupDialog>
  )
}
