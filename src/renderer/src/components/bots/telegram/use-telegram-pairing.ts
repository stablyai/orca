// One-tap Telegram pairing: starts it with the dialog, counts it down and polls until it connects.
import { useCallback, useEffect, useRef, useState, type Dispatch } from 'react'
import type { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import type { Bot } from '#shared/bot-types'
import type { ConnectorTelegramBotStatus } from '#shared/connector-bot-telegram-contract'
import { prepareTelegramPairingPhotoJpeg } from './telegram-pairing-avatar'
import {
  formatTelegramCountdown,
  startTelegramPairingPollLoop,
  type TelegramSetupAction,
  type TelegramSetupStep
} from './telegram-setup-step'

const POLL_MS = 2_000
const TICK_MS = 1_000

export function useTelegramPairing({
  bot,
  calls,
  open,
  initialStep,
  replaceTelegramBotId,
  step,
  dispatch
}: {
  bot: Bot
  calls: ReturnType<typeof botTelegramCalls>
  open: boolean
  initialStep: TelegramSetupStep
  replaceTelegramBotId: string | undefined
  step: TelegramSetupStep
  dispatch: Dispatch<TelegramSetupAction>
}) {
  const [now, setNow] = useState(() => Date.now())
  const pairingIdRef = useRef<string | null>(
    initialStep.kind === 'qr' ? (initialStep.pairing?.pairingId ?? null) : null
  )
  /** Moves on with every new start and every close, so a late answer knows nobody waits for it. */
  const startSeqRef = useRef(0)
  const botRef = useRef(bot)
  useEffect(() => {
    botRef.current = bot
  }, [bot])
  const cancelActive = useCallback(() => {
    const id = pairingIdRef.current
    pairingIdRef.current = null
    startSeqRef.current += 1
    if (id) {
      void calls.cancelPairing({ pairingId: id })
    }
  }, [calls])

  // Spent once a pairing replaced it: a later pairing here (Not you?) is a new link.
  const replaceRef = useRef(replaceTelegramBotId)
  const startNewPairing = useCallback(async () => {
    cancelActive()
    const seq = startSeqRef.current
    dispatch({ type: 'reset' })
    const profilePhotoJpeg = replaceRef.current
      ? undefined
      : await prepareTelegramPairingPhotoJpeg(botRef.current)
    if (seq !== startSeqRef.current) {
      return
    }
    const res = await calls.startPairing({
      botId: bot.id,
      ...(replaceRef.current ? { replaceTelegramBotId: replaceRef.current } : {}),
      ...(profilePhotoJpeg ? { profilePhotoJpeg } : {})
    })
    if (seq !== startSeqRef.current) {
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
  }, [bot.id, calls, cancelActive, dispatch])

  const finishPairing = useCallback(
    (connected: ConnectorTelegramBotStatus) => {
      pairingIdRef.current = null
      void refreshBotTelegram(bot.hostId)
      replaceRef.current = undefined
      dispatch({ type: 'connected', bot: connected })
    },
    [bot.hostId, dispatch]
  )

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
  }, [activePairingId, activeExpiresAt, dispatch])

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
          finishPairing(res.value.bot)
        } else {
          dispatch({ type: 'error', error: res.value.error })
        }
      }
    })
  }, [activePairingId, calls, dispatch, finishPairing])

  const countdown =
    step.kind === 'qr' && step.pairing && !step.expired
      ? formatTelegramCountdown(step.pairing.expiresAt - now)
      : null

  return { countdown, startSeqRef, replaceRef, cancelActive, startNewPairing, finishPairing }
}
