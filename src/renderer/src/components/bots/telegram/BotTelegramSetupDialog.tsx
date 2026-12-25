// @protected-copy: drawn inside the security-surface setup dialog
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_TELEGRAM_CONNECT_FAILED } from '../../../../../shared/connector-bot-telegram-contract'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import {
  TELEGRAM_BRAND,
  TelegramClaimStep,
  TelegramConnectedStep,
  TelegramQrStep,
  TelegramTokenStep,
  TelegramWebhookStep
} from './BotTelegramSetupSteps'
import {
  formatTelegramCountdown,
  INITIAL_TELEGRAM_SETUP_STEP,
  reduceTelegramSetupStep,
  startTelegramPairingPollLoop,
  telegramClaimGone,
  telegramTokenConnectLeftover,
  type TelegramSetupStep
} from './telegram-setup-step'
import { prepareTelegramPairingPhotoJpeg } from './telegram-pairing-avatar'

const POLL_MS = 2_000
const TICK_MS = 1_000

async function runWithBusy(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

export function BotTelegramSetupDialog({
  bot,
  open,
  onOpenChange,
  replaceTelegramBotId,
  initialStep = INITIAL_TELEGRAM_SETUP_STEP
}: {
  bot: Bot
  /** Reconnect: the link the new bot replaces once it pairs. */
  replaceTelegramBotId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  initialStep?: TelegramSetupStep
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const aside = useSetupStepAside()
  const [step, dispatch] = useReducer(reduceTelegramSetupStep, initialStep)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const pairingIdRef = useRef<string | null>(
    initialStep.kind === 'qr' ? (initialStep.pairing?.pairingId ?? null) : null
  )
  const calls = useMemo(() => botTelegramCalls(bot.hostId), [bot.hostId])
  const service = t('bots.telegram.serviceName', 'Telegram')

  const startSeq = useRef(0)
  const botRef = useRef(bot)
  useEffect(() => {
    botRef.current = bot
  }, [bot])
  const cancelActive = useCallback(() => {
    const id = pairingIdRef.current
    pairingIdRef.current = null
    startSeq.current += 1
    if (id) {
      void calls.cancelPairing({ pairingId: id })
    }
  }, [calls])

  // Spent once a pairing replaced it: a later pairing here (Not you?) is a new link.
  const replaceRef = useRef(replaceTelegramBotId)
  const startNewPairing = useCallback(async () => {
    cancelActive()
    const seq = startSeq.current
    dispatch({ type: 'reset' })
    const profilePhotoJpeg = replaceRef.current
      ? undefined
      : await prepareTelegramPairingPhotoJpeg(botRef.current)
    if (seq !== startSeq.current) {
      return
    }
    const res = await calls.startPairing({
      botId: bot.id,
      ...(replaceRef.current ? { replaceTelegramBotId: replaceRef.current } : {}),
      ...(profilePhotoJpeg ? { profilePhotoJpeg } : {})
    })
    if (seq !== startSeq.current) {
      // Closed or restarted while starting: this pairing is nobody's, so cancel it.
      void (res.ok && calls.cancelPairing({ pairingId: res.value.pairingId }))
      return
    }
    if (!res.ok) {
      dispatch({ type: 'error', error: res.error })
      return
    }
    pairingIdRef.current = res.value.pairingId
    setNow(Date.now())
    dispatch({ type: 'pairing_started', pairing: res.value })
  }, [bot.id, calls, cancelActive])

  const shouldAutoStart = initialStep.kind === 'qr' && !initialStep.pairing && !initialStep.expired
  useEffect(() => {
    if (!open) {
      cancelActive()
      return undefined
    }
    if (shouldAutoStart) {
      void startNewPairing()
    }
    return () => cancelActive()
  }, [open, shouldAutoStart, startNewPairing, cancelActive])

  const activePairingId =
    open && step.kind === 'qr' && !step.expired && !step.error
      ? (step.pairing?.pairingId ?? null)
      : null
  const activeExpiresAt = step.kind === 'qr' ? (step.pairing?.expiresAt ?? null) : null

  useEffect(() => {
    if (!activePairingId || !activeExpiresAt) {
      return undefined
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = (): void => {
      const current = Date.now()
      setNow(current)
      if (current >= activeExpiresAt) {
        dispatch({ type: 'expired' })
      } else {
        timer = setTimeout(tick, TICK_MS)
      }
    }
    timer = setTimeout(tick, TICK_MS)
    return () => {
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [activePairingId, activeExpiresAt])

  useEffect(() => {
    if (!activePairingId) {
      return undefined
    }
    return startTelegramPairingPollLoop({
      intervalMs: POLL_MS,
      poll: () => calls.pollPairing({ pairingId: activePairingId }),
      onResult: (res) => {
        if (!res.ok) {
          dispatch({ type: 'error', error: res.error })
        } else if (res.value.status === 'pending') {
          dispatch({ type: 'expires_updated', expiresAt: res.value.expiresAt })
        } else if (res.value.status === 'expired') {
          pairingIdRef.current = null
          dispatch({ type: 'expired' })
        } else if (res.value.status === 'webhook_conflict') {
          dispatch({
            type: 'webhook_conflict',
            pairingId: activePairingId,
            webhookUrl: res.value.webhookUrl
          })
        } else if (res.value.status === 'connected') {
          pairingIdRef.current = null
          void refreshBotTelegram(bot.hostId)
          replaceRef.current = undefined
          dispatch({ type: 'connected', bot: res.value.bot })
        } else {
          dispatch({ type: 'error', error: res.value.error })
        }
      }
    })
  }, [activePairingId, bot.hostId, calls])

  const handleRetryConnect = (): void => {
    // The host drops the pairing on a rejected token, so only other errors retry the same one.
    const sameAgain = step.error && step.error !== 'unauthorized' && step.error !== 'invalid_token'
    if (step.kind === 'qr' && step.pairing && !step.expired && sameAgain) {
      dispatch({ type: 'clear_error' })
      return
    }
    void startNewPairing()
  }

  const handleClearWebhook = (): void => {
    if (step.kind !== 'webhook_conflict') {
      return
    }
    const { pairingId } = step
    const seq = startSeq.current
    void runWithBusy(setBusy, async () => {
      const res = await calls.clearWebhookAndConnect({ pairingId })
      if (seq !== startSeq.current) {
        if (res.ok && res.value.status === 'connected') {
          void refreshBotTelegram(bot.hostId)
        }
        return
      }
      if (!res.ok) {
        dispatch({ type: 'error', error: res.error })
      } else if (res.value.status === 'connected') {
        pairingIdRef.current = null
        void refreshBotTelegram(bot.hostId)
        replaceRef.current = undefined
        dispatch({ type: 'connected', bot: res.value.bot })
      } else if (res.value.status === 'auth_error') {
        dispatch({ type: 'error', error: res.value.error })
      }
    })
  }

  // The one-tap pairing is dropped: only one way connects at a time.
  const handleUseToken = (): void => {
    cancelActive()
    dispatch({ type: 'show_token' })
  }

  const handleConnectToken = (token: string): void => {
    const seq = startSeq.current
    dispatch({ type: 'clear_error' })
    void runWithBusy(setBusy, async () => {
      const res = await calls
        .connectToken({
          botId: bot.id,
          token,
          ...(replaceRef.current ? { replaceTelegramBotId: replaceRef.current } : {})
        })
        .catch(() => ({ ok: false as const, error: BOT_TELEGRAM_CONNECT_FAILED }))
      if (seq !== startSeq.current) {
        // Closed while checking: nobody is left to send the pair code, so take the silent bot back.
        const leftover = telegramTokenConnectLeftover(res)
        if (leftover) {
          void calls
            .disconnect({ botId: bot.id, telegramBotId: leftover })
            .then(() => refreshBotTelegram(bot.hostId))
        }
        return
      }
      if (!res.ok) {
        dispatch({ type: 'error', error: res.error })
        return
      }
      void refreshBotTelegram(bot.hostId)
      replaceRef.current = undefined
      dispatch(
        res.value.status === 'claimed'
          ? { type: 'connected', bot: res.value.bot }
          : { type: 'claim', bot: res.value.bot, code: res.value.code }
      )
    })
  }

  const claimBotId = open && step.kind === 'claim' ? step.bot.telegramBotId : null
  useEffect(() => {
    if (!claimBotId) {
      return undefined
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    let alive = true
    const poll = async (): Promise<void> => {
      const res = await calls.claimState({ telegramBotId: claimBotId }).catch(() => null)
      if (!alive) {
        return
      }
      if (res?.ok && res.value.status === 'claimed') {
        void refreshBotTelegram(bot.hostId)
        dispatch({ type: 'connected', bot: res.value.bot })
        return
      }
      if (res?.ok && res.value.status === 'pending') {
        dispatch({ type: 'claim', bot: res.value.bot, code: res.value.code })
      }
      if (telegramClaimGone(res)) {
        // Removed elsewhere (Disconnect, another window): its code can never finish, so start over.
        dispatch({ type: 'show_token' })
        return
      }
      timer = setTimeout(() => void poll(), POLL_MS)
    }
    timer = setTimeout(() => void poll(), POLL_MS)
    return () => {
      alive = false
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [claimBotId, bot.hostId, calls])

  const handleNotYou = (): void => {
    if (step.kind !== 'connected' || busy) {
      return
    }
    const { telegramBotId } = step.bot
    const seq = startSeq.current
    void runWithBusy(setBusy, async () => {
      const confirmed = await confirm({
        title: t('bots.telegram.setup.notYouTitle', 'Disconnect and switch Telegram account?'),
        description: t(
          'bots.telegram.setup.notYouBody',
          'This disconnects the current Telegram bot and starts a new link for {{name}}.',
          { name: bot.name }
        ),
        confirmLabel: t('bots.telegram.setup.notYouConfirm', 'Switch account'),
        confirmVariant: 'destructive'
      })
      if (!confirmed || seq !== startSeq.current) {
        return
      }
      const gone = await calls.disconnect({ botId: bot.id, telegramBotId })
      void refreshBotTelegram(bot.hostId)
      if (gone.ok && seq === startSeq.current) {
        await startNewPairing()
      }
    })
  }

  const handleClose = (): void => {
    cancelActive()
    onOpenChange(false)
  }

  const countdown =
    step.kind === 'qr' && step.pairing && !step.expired
      ? formatTelegramCountdown(step.pairing.expiresAt - now)
      : null

  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          cancelActive()
        }
        onOpenChange(next)
      }}
      aside={aside}
      connector={TELEGRAM_BRAND}
      service={service}
      botName={bot.name}
      waiting={step.kind === 'qr' && !step.expired && !step.error}
      contentClassName="sm:max-w-[456px]"
      // Focus lands on the dialog, not a button, so opening does not show a stray focus ring.
      onOpenAutoFocus={(event) => {
        if (step.kind === 'token' || step.kind === 'connected') {
          return
        }
        event.preventDefault()
        if (event.currentTarget instanceof HTMLElement) {
          event.currentTarget.focus()
        }
      }}
    >
      {step.kind === 'qr' ? (
        <TelegramQrStep
          botName={bot.name}
          pairing={step.pairing}
          expired={step.expired}
          error={step.error}
          countdown={countdown}
          onRetry={handleRetryConnect}
          onUseToken={handleUseToken}
          onClose={handleClose}
        />
      ) : step.kind === 'token' ? (
        <TelegramTokenStep
          botName={bot.name}
          error={step.error}
          busy={busy}
          onEdit={() => dispatch({ type: 'clear_error' })}
          onSubmit={handleConnectToken}
          onBack={() => void startNewPairing()}
        />
      ) : step.kind === 'claim' ? (
        <TelegramClaimStep
          botName={bot.name}
          botUsername={step.bot.botUsername}
          code={step.code}
          onClose={handleClose}
        />
      ) : step.kind === 'webhook_conflict' ? (
        <TelegramWebhookStep
          botName={bot.name}
          webhookUrl={step.webhookUrl}
          error={step.error}
          busy={busy}
          onConfirm={handleClearWebhook}
          onClose={handleClose}
        />
      ) : (
        <TelegramConnectedStep
          botName={bot.name}
          status={step.bot}
          busy={busy}
          onNotYou={handleNotYou}
          onClose={handleClose}
        />
      )}
    </ConnectorSetupDialog>
  )
}
