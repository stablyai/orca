// @protected-copy: drawn inside the security-surface setup dialog
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botDingTalkCalls, refreshBotDingTalk, useBotDingTalk } from '@/lib/bot-dingtalk-state'
import { DINGTALK_SETUP_FAILED } from '../../../../../shared/connector-bot-dingtalk-contract'
import type { Bot } from '../../../../../shared/bot-types'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { DingTalkSetupStepView, type DingTalkSetupStep } from './BotDingTalkSetupSteps'

export function DingTalkSetupShell(p: { open: boolean; close: () => void; children: ReactNode }) {
  const t = useTranslate()
  return (
    <Dialog open={p.open} onOpenChange={p.close}>
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <BotAppBrandLogo app={{ id: 'dingtalk' }} size="lg" />
              {t('bots.dingtalk.title', 'Connect DingTalk')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t('bots.dingtalk.description', 'Connect a DingTalk robot to this bot’s computer.')}
          </DialogDescription>
        </DialogHeader>
        {p.children}
      </DialogContent>
    </Dialog>
  )
}

export function BotDingTalkSetupDialog(p: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { bot } = p
  const view = useBotDingTalk(bot.hostId, p.open)
  const clientId = bot.dingtalkApp?.clientId
  const [step, setStep] = useState<DingTalkSetupStep>({ kind: clientId ? 'manual' : 'qr' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const generation = useRef(0)
  const calls = botDingTalkCalls(bot.hostId)
  const app =
    view.status === 'ready' ? view.apps.find((entry) => entry.botId === bot.id) : undefined
  const qr = step.kind === 'qr' ? step.registration : undefined

  useEffect(() => {
    if (!qr) {
      return
    }
    const { pollQr, cancelQr } = botDingTalkCalls(bot.hostId)
    let active = true
    const next = async () => {
      const result = await pollQr(qr.id)
      if (!active) {
        return
      }
      if (result.ok && result.value === 'waiting') {
        timer = setTimeout(() => void next(), qr.intervalMs)
      } else if (result.ok && result.value === 'ready') {
        setStep({ kind: 'qr', registration: qr, ready: true })
      } else {
        setStep({ kind: 'qr' })
        setError(DINGTALK_SETUP_FAILED)
      }
    }
    let timer = setTimeout(() => void next(), qr.intervalMs)
    return () => {
      active = false
      clearTimeout(timer)
      void cancelQr(qr.id)
    }
  }, [qr, bot.hostId])
  useEffect(
    () => () => {
      generation.current++
    },
    []
  )

  const showQr = async () => {
    const current = ++generation.current
    setBusy(true)
    setError(undefined)
    const result = await calls.startQr(bot.id)
    if (current !== generation.current) {
      if (result.ok) {
        void calls.cancelQr(result.value.id)
      }
      return
    }
    setBusy(false)
    if (result.ok) {
      setStep({ kind: 'qr', registration: result.value })
    } else {
      setError(result.error)
    }
  }
  const connect = async (run: () => ReturnType<typeof calls.connect>) => {
    setBusy(true)
    setError(undefined)
    const current = generation.current
    const result = await run()
    void refreshBotHost(bot.hostId)
    void refreshBotDingTalk(bot.hostId)
    if (current !== generation.current) {
      return
    }
    setBusy(false)
    setError(result.ok ? undefined : result.error)
    setStep(result.ok ? { kind: 'pair' } : { kind: step.kind === 'manual' ? 'manual' : 'qr' })
  }
  const close = () => {
    generation.current++
    p.onOpenChange(false)
  }
  return (
    <DingTalkSetupShell open={p.open} close={close}>
      <DingTalkSetupStepView
        step={step.kind === 'pair' ? { ...step, app } : step}
        clientId={clientId}
        busy={busy}
        error={error}
        close={close}
        showQr={() => void showQr()}
        useManual={() => {
          generation.current++
          setBusy(false)
          setError(undefined)
          setStep({ kind: 'manual' })
        }}
        finishQr={(id) => void connect(() => calls.finishQr(id))}
        connect={(credentials) => void connect(() => calls.connect(bot.id, credentials))}
      />
    </DingTalkSetupShell>
  )
}
