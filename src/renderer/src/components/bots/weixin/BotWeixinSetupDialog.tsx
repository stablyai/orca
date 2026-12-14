// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { WeixinIcon } from '@/components/icons/WeixinIcon'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { botWeixinCalls } from '@/lib/bot-weixin-calls'
import { refreshBotWeixin } from '@/lib/bot-weixin-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import type { Bot } from '../../../../../shared/bot-types'
import {
  isValidWeixinVerifyCode,
  type WeixinLoginState
} from '../../../../../shared/connector-bot-weixin-contract'
import { ConnectorQrFrame } from '../ConnectorQrStep'
import { ConnectorSetupHeader } from '../connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { DialogFooter } from '@/components/ui/dialog'

const WEIXIN = { id: 'weixin', Icon: WeixinIcon } as const
const POLL_INTERVAL_MS = 1_200
const WAITING_STATES: readonly WeixinLoginState[] = [
  'waiting',
  'scanned',
  'need_verify_code',
  'refreshing'
]

export function BotWeixinSetupDialog({
  bot,
  open,
  onOpenChange
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  useConnectorSetupOpen(open)
  const aside = useSetupStepAside()
  const [state, setState] = useState<WeixinLoginState>('idle')
  const [qrContent, setQrContent] = useState<string | null>(null)
  const [refreshCount, setRefreshCount] = useState(0)
  const [reason, setReason] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const attempt = useRef(0)
  const calls = botWeixinCalls(bot.hostId)

  const close = (next: boolean): void => {
    attempt.current += 1
    if (!next) {
      void calls.cancelLogin()
    }
    setCode('')
    onOpenChange(next)
  }

  useEffect(() => {
    if (!open) {
      return undefined
    }
    let alive = true
    const run = attempt.current
    void calls
      .startLogin({ botId: bot.id })
      .then((res) => {
        if (!alive || attempt.current !== run) {
          return
        }
        if (!res.ok) {
          setState('failed')
          setReason(res.error)
          return
        }
        if (res.value.status === 'failed') {
          setState('failed')
          setReason(res.value.reason ?? null)
          return
        }
        setState('waiting')
        setQrContent(res.value.qrContent ?? null)
      })
      .catch(() => alive && setState('failed'))
    return () => {
      alive = false
    }
  }, [bot.id, calls, open])

  const polling = open && WAITING_STATES.includes(state)
  useEffect(() => {
    if (!polling) {
      return undefined
    }
    const run = attempt.current
    let alive = true
    const timer = setTimeout(async () => {
      const res = await calls.pollLogin().catch(() => null)
      if (!alive || attempt.current !== run || !res?.ok) {
        return
      }
      const value = res.value
      setState(value.status)
      setQrContent(value.qrContent ?? null)
      setRefreshCount(value.refreshCount ?? 0)
      setReason(value.reason ?? null)
      if (value.status === 'confirmed') {
        attempt.current += 1
        toast.success(t('bots.weixin.setup.connected', 'Connected to WeChat'))
        void refreshBotWeixin(bot.hostId)
        onOpenChange(false)
      }
    }, POLL_INTERVAL_MS)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [bot.hostId, calls, onOpenChange, polling, state, t])

  const submitCode = async (): Promise<void> => {
    if (!isValidWeixinVerifyCode(code)) {
      return
    }
    setBusy(true)
    const res = await calls.submitVerifyCode({ code: code.trim() }).catch(() => null)
    setBusy(false)
    if (!res?.ok) {
      toast.error(t('bots.weixin.setup.codeRejected', 'WeChat did not accept those digits.'))
      setCode('')
      return
    }
    setState('waiting')
  }

  const retry = (): void => {
    setReason(null)
    setState('waiting')
    attempt.current += 1
    const run = attempt.current
    void calls.startLogin({ botId: bot.id }).then((res) => {
      if (attempt.current !== run) {
        return
      }
      if (!res.ok || res.value.status === 'failed') {
        setState('failed')
        return
      }
      setQrContent(res.value.qrContent ?? null)
    })
  }

  const statusLine = (): React.ReactNode => {
    switch (state) {
      case 'waiting':
        return t('bots.weixin.setup.waiting', 'Scan this code with WeChat on your phone.')
      case 'refreshing':
        return t('bots.weixin.setup.refreshing', 'That code expired. Showing a new one…')
      case 'scanned':
        return t('bots.weixin.setup.scanned', 'Scanned. Confirm the sign-in on your phone.')
      case 'need_verify_code':
        return (
          <div className="flex flex-col items-center gap-2">
            <p className="text-xs text-muted-foreground">
              {t('bots.weixin.setup.enterCode', 'Enter the digits WeChat shows on your phone.')}
            </p>
            <div className="flex items-center gap-2">
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label={t('bots.weixin.setup.codeLabel', 'Digits from WeChat')}
                className="w-28 text-center"
              />
              <Button
                type="button"
                size="sm"
                disabled={busy || !isValidWeixinVerifyCode(code)}
                onClick={() => void submitCode()}
              >
                {t('bots.weixin.setup.submitCode', 'Send digits')}
              </Button>
            </div>
          </div>
        )
      case 'expired':
        return t(
          'bots.weixin.setup.expired',
          reason === 'refresh_limit'
            ? 'This code expired too many times. Try again in a moment.'
            : 'This code expired.'
        )
      case 'cancelled':
        return t('bots.weixin.setup.cancelled', 'Setup cancelled.')
      case 'failed':
        return t('bots.weixin.setup.failed', 'Could not start the WeChat sign-in. Try again.')
      case 'confirmed':
        return t('bots.weixin.setup.connected', 'Connected to WeChat')
      case 'idle':
        return null
    }
  }

  const inactive = !polling || state === 'refreshing'
  const canRetry = state === 'expired' || state === 'failed' || state === 'cancelled'

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={close}
      aside={aside}
      connector={WEIXIN}
      service={t('bots.weixin.serviceName', 'WeChat')}
      botName={bot.name}
      waiting={polling}
    >
      <ConnectorSetupHeader
        connector={WEIXIN}
        title={t('bots.weixin.setup.title', 'Connect {{name}} to WeChat', { name: bot.name })}
        intro={t(
          'bots.weixin.setup.intro',
          'Scan with the WeChat account that will talk to {{name}}. Only that account can ask, one to one.',
          { name: bot.name }
        )}
      />
      <div className="flex flex-col items-center gap-3.5 px-3 py-2 text-center">
        <ConnectorQrFrame
          value={qrContent}
          label={t('bots.weixin.setup.qrAria', 'WeChat sign-in code')}
          inactive={inactive}
        />
        <div className="flex min-h-10 max-w-[340px] flex-col items-center gap-1.5 text-[13px] leading-relaxed text-foreground/90">
          {statusLine()}
          {refreshCount > 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('bots.weixin.setup.refreshed', 'Code refreshed {{count}} time(s).', {
                count: refreshCount
              })}
            </p>
          ) : null}
          {canRetry ? (
            <Button type="button" variant="link-underlined" size="inlineText" onClick={retry}>
              {t('bots.weixin.setup.tryAgain', 'Show a new code')}
            </Button>
          ) : null}
        </div>
      </div>
      <DialogFooter className="sm:justify-end">
        <Button type="button" variant="ghost" onClick={() => close(false)}>
          {t('bots.weixin.setup.close', 'Close')}
        </Button>
      </DialogFooter>
    </ConnectorSetupDialog>
  )
}
