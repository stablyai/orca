// The QR code of a Feishu/Lark setup: starts it, counts it down and polls until it was scanned.
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '#shared/bot-types'
import { EMPTY_LARK_MANUAL_DRAFT, type LarkManualDraft } from './BotLarkManualSteps'
import {
  LARK_SETUP_ERR,
  larkHostSetupError,
  type LarkSetupEvent,
  type LarkSetupStep
} from './lark-setup-step'

const MAX_POLL_FAILURES = 3
const IDLE_POLL = { seq: 0, delayMs: 5_000, failures: 0 }

function qrExpiryWindow(s: { expiresInSec?: number; expiresAt: number }): [number, number] {
  const now = Date.now()
  const ttlMs = s.expiresInSec ? s.expiresInSec * 1_000 : Math.max(0, s.expiresAt - now)
  return [ttlMs, now + ttlMs]
}

export function useLarkQrSession({
  bot,
  calls,
  open,
  startStep,
  step,
  dispatch,
  setDraft
}: {
  bot: Bot
  calls: ReturnType<typeof botLarkCalls>
  open: boolean
  startStep: LarkSetupStep
  step: LarkSetupStep
  dispatch: Dispatch<LarkSetupEvent>
  setDraft: Dispatch<SetStateAction<LarkManualDraft>>
}) {
  const initExp = startStep.kind === 'qr' && startStep.session ? startStep.session.expiresAt : 0
  const [remainingMs, setRemainingMs] = useState(() => Math.max(0, initExp - Date.now()))
  const [poll, setPoll] = useState(IDLE_POLL)
  const sessionIdRef = useRef<string | null>(null)
  const attemptRef = useRef(0)
  const approvalRef = useRef({ seq: 0, inFlight: false })
  const expiresAtRef = useRef(initExp)

  /** Answers still on their way, to a code or an approval check, no longer count. */
  const dropAnswers = useCallback(() => {
    attemptRef.current += 1
    approvalRef.current = { seq: approvalRef.current.seq + 1, inFlight: false }
  }, [])
  const cancelQr = useCallback(() => {
    dropAnswers()
    const id = sessionIdRef.current
    sessionIdRef.current = null
    if (id) {
      void botLarkCalls(bot.hostId).cancelQr({ sessionId: id })
    }
  }, [bot.hostId, dropAnswers])
  useEffect(() => cancelQr, [cancelQr])

  const resetQr = () => {
    cancelQr()
    setPoll({ ...IDLE_POLL })
  }
  const startQr = async (region: 'feishu' | 'lark') => {
    resetQr()
    const attempt = attemptRef.current
    expiresAtRef.current = 0
    setRemainingMs(0)
    dispatch({ type: 'qr_starting', region })
    const res = await calls.startQr({ botId: bot.id, region })
    if (attemptRef.current !== attempt) {
      if (res.ok) {
        void calls.cancelQr({ sessionId: res.value.sessionId })
      }
      return
    }
    if (!res.ok) {
      return dispatch({ type: 'qr_failed', error: larkHostSetupError(res) })
    }
    const [ttlMs, expAt] = qrExpiryWindow(res.value)
    sessionIdRef.current = res.value.sessionId
    expiresAtRef.current = expAt
    setRemainingMs(ttlMs)
    setPoll({ seq: 1, delayMs: res.value.intervalSec * 1_000, failures: 0 })
    dispatch({ type: 'qr_started', session: res.value })
  }

  const qrSessionId = step.kind === 'qr' ? (step.session?.sessionId ?? null) : null
  const qrActive =
    open && step.kind === 'qr' && step.session !== null && !step.expired && step.error === null
  useEffect(() => {
    if (!qrActive) {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: 1_000,
      run: async () => {
        const left = Math.max(0, expiresAtRef.current - Date.now())
        setRemainingMs(left)
        if (left === 0) {
          // Else a scan of the last moment connects behind the offer of a new code.
          cancelQr()
          dispatch({ type: 'qr_expired' })
        }
      }
    })
  }, [cancelQr, dispatch, qrActive])

  useEffect(() => {
    if (!qrActive || !qrSessionId || poll.seq === 0) {
      return undefined
    }
    let alive = true
    const nextPoll = (delayMs: number, failures = 0) =>
      setPoll((q) => ({ seq: q.seq + 1, delayMs, failures }))
    const timer = setTimeout(async () => {
      const res = await botLarkCalls(bot.hostId).pollQr({ sessionId: qrSessionId })
      if (!alive) {
        return
      }
      if (!res.ok) {
        if (poll.failures + 1 >= MAX_POLL_FAILURES) {
          sessionIdRef.current = null
          return dispatch({ type: 'qr_failed', error: LARK_SETUP_ERR.generic })
        }
        return nextPoll(Math.min(30_000, poll.delayMs * 2), poll.failures + 1)
      }
      const v = res.value
      if (v.status === 'pending' || v.status === 'domain_switched') {
        if (v.status === 'domain_switched') {
          dispatch({ type: 'qr_domain_switched', region: v.region })
        }
        return nextPoll(v.nextIntervalSec * 1_000)
      }
      sessionIdRef.current = null
      if (
        v.status === 'connected' ||
        v.status === 'pending_admin' ||
        v.status === 'pending_enable'
      ) {
        setDraft(EMPTY_LARK_MANUAL_DRAFT)
        void refreshBotLark(bot.hostId)
        return dispatch({ type: v.status, app: v.app })
      }
      dispatch(
        v.status === 'expired'
          ? { type: 'qr_expired' }
          : { type: 'qr_failed', error: v.status === 'error' ? v.error : LARK_SETUP_ERR.denied }
      )
    }, poll.delayMs)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [bot.hostId, dispatch, poll, qrActive, qrSessionId, setDraft])

  return { remainingMs, attemptRef, approvalRef, dropAnswers, cancelQr, resetQr, startQr }
}
