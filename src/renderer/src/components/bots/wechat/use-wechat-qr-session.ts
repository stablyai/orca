// The WeChat QR session lifecycle for the setup dialog: start, long-poll, PIN, refresh, cancel.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botWechatCalls } from '@/lib/bot-wechat-calls'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { Bot } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../bot-presentation'

const MAX_POLL_FAILURES = 3
const QR_POLL_BASE_MS = 2_000
const QR_POLL_MAX_MS = 30_000
// iLink's QR lapses in about two minutes, shorter than opening the dialog, reaching for the phone, scanning and confirming; swap a lapsed code for a fresh one instead of dead-ending the session.
const MAX_QR_AUTO_REFRESHES = 6

export type QrPhase = 'idle' | 'waiting' | 'verify' | 'done'
export type WechatQrError = 'expired' | 'verify_code_blocked' | 'binded_redirect' | 'generic'

export function toWechatQrError(error: string): WechatQrError {
  if (error === 'verify_code_blocked') {
    return 'verify_code_blocked'
  }
  if (error === 'binded_redirect') {
    return 'binded_redirect'
  }
  return 'generic'
}

export type WechatQrSession = {
  phase: QrPhase
  qrUrl: string | null
  sessionId: string | null
  remainingMs: number
  expired: boolean
  error: WechatQrError | null
  verifyCode: string
  verifyCodeError: string | null
  setVerifyCode: (value: string) => void
  start: () => Promise<void>
  submitVerifyCode: () => Promise<void>
  cancel: () => void
}

export function useWechatQrSession(
  bot: Bot,
  open: boolean,
  onConnected: () => void,
  replaceWechatBotId?: string
): WechatQrSession {
  const t = useTranslate()
  const [phase, setPhase] = useState<QrPhase>('idle')
  const [qrUrl, setQrUrl] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [expiresAt, setExpiresAt] = useState(0)
  const [remainingMs, setRemainingMs] = useState(0)
  const [expired, setExpired] = useState(false)
  const [error, setError] = useState<WechatQrError | null>(null)
  const [verifyCode, setVerifyCode] = useState('')
  const [verifyCodeError, setVerifyCodeError] = useState<string | null>(null)
  const pollDelayRef = useRef(QR_POLL_BASE_MS)
  const pollFailuresRef = useRef(0)
  const autoRefreshesRef = useRef(0)
  const calls = botWechatCalls(bot.hostId)
  const callsRef = useRef(calls)
  callsRef.current = calls
  const onConnectedRef = useRef(onConnected)
  onConnectedRef.current = onConnected
  const mountedRef = useRef(true)
  useEffect(
    () => () => {
      mountedRef.current = false
    },
    []
  )
  // Bumped when a PIN submission leaves the session pending, so the poll effect restarts.
  const [pollKick, setPollKick] = useState(0)
  const refreshForExpiryRef = useRef<() => Promise<void>>(async () => {})

  const cancel = useCallback(() => {
    setSessionId((current) => {
      if (current) {
        void callsRef.current.cancelQr({ sessionId: current })
      }
      return null
    })
  }, [])

  const start = useCallback(async () => {
    cancel()
    setError(null)
    setExpired(false)
    setVerifyCode('')
    const res = await callsRef.current.startQr({
      botId: bot.id,
      // The first scan of a targeted reconnect must carry the target too, or a different
      // account binds as an extra link instead of replacing the old one.
      ...(replaceWechatBotId ? { replaceWechatBotId } : {})
    })
    if (!res.ok) {
      setError('generic')
      throw new Error(botErrorMessage(res.error))
    }
    setSessionId(res.value.sessionId)
    setQrUrl(res.value.qrUrl)
    setExpiresAt(res.value.expiresAt)
    setRemainingMs(Math.max(0, res.value.expiresAt - Date.now()))
    autoRefreshesRef.current = 0
    setPhase('waiting')
    pollDelayRef.current = QR_POLL_BASE_MS
    pollFailuresRef.current = 0
  }, [bot.id, cancel, replaceWechatBotId])

  // A lapsed code is swapped for a fresh one; the owner keeps scanning until the bind sticks.
  const refreshForExpiry = useCallback(async () => {
    try {
      const res = await callsRef.current.startQr({
        botId: bot.id,
        // A targeted reconnect must keep its replacement target through the QR path too, or a
        // scanned different account binds as an extra link instead of replacing.
        ...(replaceWechatBotId ? { replaceWechatBotId } : {})
      })
      if (!res.ok) {
        setExpired(true)
        return
      }
      setSessionId(res.value.sessionId)
      setQrUrl(res.value.qrUrl)
      setExpiresAt(res.value.expiresAt)
      setRemainingMs(Math.max(0, res.value.expiresAt - Date.now()))
      setPhase('waiting')
      pollDelayRef.current = QR_POLL_BASE_MS
    } catch {
      setExpired(true)
    }
  }, [bot.id, replaceWechatBotId])
  refreshForExpiryRef.current = refreshForExpiry

  // Open the dialog with the QR already waiting: the boss asked for scanning, not pasting.
  useEffect(() => {
    if (open && phase === 'idle') {
      void start().catch(() => {
        // The error row under the QR keeps the reason.
      })
    }
  }, [open, phase, start])

  // The expiry countdown must keep running during PIN entry: the QR window does not pause there.
  const qrActive =
    open &&
    (phase === 'waiting' || phase === 'verify') &&
    sessionId !== null &&
    !expired &&
    error === null
  useEffect(() => {
    if (!qrActive) {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: 1_000,
      run: () => {
        const left = Math.max(0, expiresAt - Date.now())
        setRemainingMs(left)
        if (left === 0) {
          setExpired(true)
        }
      }
    })
  }, [qrActive, expiresAt])

  useEffect(() => {
    if (!qrActive || sessionId === null) {
      return undefined
    }
    let alive = true
    const delayMs = pollDelayRef.current
    const pollTimer = window.setTimeout(() => void poll(), delayMs)
    const poll = async (): Promise<void> => {
      const res = await callsRef.current.pollQr({ sessionId })
      if (!alive) {
        // Local expiry does not cancel the host's request: a confirmation that lands after
        // expiry still linked the bot, so reconcile instead of discarding the result. An
        // unmounted dialog must not run its closure and close another connector's dialog.
        if (mountedRef.current && res.ok && res.value.status === 'connected') {
          onConnectedRef.current()
        }
        return
      }
      if (!res.ok) {
        pollFailuresRef.current += 1
        if (pollFailuresRef.current >= MAX_POLL_FAILURES) {
          setError('generic')
          return
        }
        const backoff = Math.min(QR_POLL_MAX_MS, pollDelayRef.current * 2)
        pollDelayRef.current = backoff
        window.setTimeout(() => void poll(), backoff)
        return
      }
      pollFailuresRef.current = 0
      pollDelayRef.current = QR_POLL_BASE_MS
      const value = res.value
      if (value.status === 'pending' || value.status === 'scaned') {
        window.setTimeout(() => void poll(), pollDelayRef.current)
        return
      }
      if (value.status === 'need_verifycode') {
        setPhase('verify')
        return
      }
      setSessionId(null)
      if (value.status === 'connected') {
        setPhase('done')
        onConnectedRef.current()
        return
      }
      if (value.status === 'expired') {
        if (autoRefreshesRef.current < MAX_QR_AUTO_REFRESHES) {
          autoRefreshesRef.current += 1
          void refreshForExpiryRef.current()
          return
        }
        setExpired(true)
        return
      }
      setError(toWechatQrError(value.error))
    }
    return () => {
      alive = false
      window.clearTimeout(pollTimer)
    }
  }, [qrActive, sessionId, pollKick])

  const submitVerifyCode = useCallback(async () => {
    if (sessionId === null || !verifyCode.trim()) {
      return
    }
    const res = await callsRef.current.pollQr({ sessionId, verifyCode: verifyCode.trim() })
    if (!res.ok) {
      setError('generic')
      return
    }
    const value = res.value
    if (value.status === 'connected') {
      setSessionId(null)
      setPhase('done')
      onConnectedRef.current()
      return
    }
    if (value.status === 'need_verifycode') {
      setVerifyCode('')
      setVerifyCodeError(
        t('bots.wechat.setup.qrPinWrong', 'That code did not match. Try the newest one.')
      )
      return
    }
    // Terminal host outcomes (blocked PIN, already bound) end the session; resuming the poll
    // would only report expired and hide the instruction to start again.
    if (value.status === 'error') {
      setSessionId(null)
      setError(toWechatQrError(value.error))
      return
    }
    if (value.status === 'expired') {
      setSessionId(null)
      setExpired(true)
      return
    }
    setPhase('waiting')
    setVerifyCode('')
    setVerifyCodeError(null)
    // A pending answer after the PIN leaves no scheduled poll; restart it via the kick.
    setPollKick((current) => current + 1)
  }, [sessionId, verifyCode, t])

  useEffect(() => cancel, [cancel])

  return {
    phase,
    qrUrl,
    sessionId,
    remainingMs,
    expired,
    error,
    verifyCode,
    verifyCodeError,
    setVerifyCode,
    start,
    submitVerifyCode,
    cancel
  }
}
