import { useCallback, useEffect, useRef, useState } from 'react'
import {
  isFeishuAuthorizationUrl,
  type FeishuDmAllowlist,
  type FeishuGroupPolicy,
  type FeishuQrBeginResult,
  type FeishuQrErrorCode,
  type FeishuQrStatus
} from '../../../../../shared/bots/feishu-local'
import { useStableBotRef, type BotRef } from '@/lib/bot-hosts'
import { feishuCall } from './feishu-local-client'
import { BotFeishuQrFields, type FeishuQrView } from './BotFeishuQrFields'

const POLL_INTERVAL_MS = 1000
const MAX_POLL_INTERVAL_MS = 30_000
const UNKNOWN_ERROR: FeishuQrErrorCode = 'unknown'

export function BotFeishuQrSetup({
  bot: listedBot,
  dmAllowlist,
  group,
  autoStart = false,
  disabled,
  onOpen,
  onOpenApp,
  onSuccess
}: {
  bot: BotRef
  dmAllowlist: FeishuDmAllowlist | null
  group: FeishuGroupPolicy | null
  /** Starts a session as soon as the dialog opens; the QR is shown without an extra click. */
  autoStart?: boolean
  disabled: boolean
  onOpen: (url: string) => void
  onOpenApp: (appId: string) => void
  onSuccess?: () => void
}): React.JSX.Element {
  const bot = useStableBotRef(listedBot)
  const [view, setView] = useState<FeishuQrView>({ kind: 'idle' })
  const [session, setSession] = useState<{ id: string; authUrl: string } | null>(null)
  const attempt = useRef(0)
  const closed = useRef(false)
  const started = useRef(false)
  const onSuccessRef = useRef(onSuccess)
  // Sync in the preceding effect so a changing callback cannot restart the poll, whose cleanup cancels the QR.
  useEffect(() => {
    onSuccessRef.current = onSuccess
  }, [onSuccess])

  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])

  const start = useCallback(async (): Promise<void> => {
    const current = ++attempt.current
    setView({ kind: 'starting' })
    try {
      const result = await feishuCall<FeishuQrBeginResult>(bot, 'qrBegin', {
        botId: bot.id,
        ...(dmAllowlist ? { dmAllowlist } : {}),
        ...(group ? { group } : {})
      })
      if (closed.current || current !== attempt.current) {
        if (result.ok) {
          void feishuCall(bot, 'qrCancel', { botId: bot.id, sessionId: result.sessionId }).catch(
            () => {}
          )
        }
        return
      }
      if (!result.ok) {
        if (result.error === 'cancelled') {
          setSession(null)
          setView({ kind: 'replaced' })
        } else {
          setView({ kind: 'error', error: result.error })
        }
        return
      }
      if (!isFeishuAuthorizationUrl(result.authUrl)) {
        void feishuCall(bot, 'qrCancel', { botId: bot.id, sessionId: result.sessionId }).catch(
          () => {}
        )
        setView({ kind: 'error', error: UNKNOWN_ERROR })
        return
      }
      setSession({ id: result.sessionId, authUrl: result.authUrl })
      setView({ kind: 'waiting', authUrl: result.authUrl, expireIn: result.expireIn })
    } catch {
      if (!closed.current && current === attempt.current) {
        setView({ kind: 'error', error: UNKNOWN_ERROR })
      }
    }
  }, [bot, dmAllowlist, group])

  useEffect(() => {
    if (!autoStart || disabled || started.current) {
      return
    }
    started.current = true
    void start()
  }, [autoStart, disabled, start])

  useEffect(() => {
    if (!session) {
      return
    }
    let alive = true
    let delay = POLL_INTERVAL_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const next = await feishuCall<FeishuQrStatus>(bot, 'qrStatus', {
          botId: bot.id,
          sessionId: session.id
        })
        if (!alive) {
          return
        }
        if (next.status === 'connected') {
          onSuccessRef.current?.()
          return
        }
        if (next.status === 'error') {
          if (next.error === 'cancelled') {
            setSession(null)
            setView({ kind: 'replaced' })
          } else {
            setView({ kind: 'error', error: next.error, appId: next.appId })
          }
          return
        }
        delay = POLL_INTERVAL_MS
        timer = setTimeout(() => void poll(), delay)
      } catch {
        if (alive) {
          delay = Math.min(delay * 2, MAX_POLL_INTERVAL_MS)
          timer = setTimeout(() => void poll(), delay)
        }
      }
    }
    timer = setTimeout(() => void poll(), delay)
    return () => {
      alive = false
      clearTimeout(timer)
      void feishuCall(bot, 'qrCancel', { botId: bot.id, sessionId: session.id }).catch(() => {})
    }
  }, [bot, session])

  const cancel = (): void => {
    attempt.current += 1
    const current = session
    setSession(null)
    setView({ kind: 'idle' })
    if (current) {
      void feishuCall(bot, 'qrCancel', { botId: bot.id, sessionId: current.id }).catch(() => {})
    }
  }

  const open = (url: string): void => {
    if (isFeishuAuthorizationUrl(url)) {
      onOpen(url)
    }
  }

  return (
    <BotFeishuQrFields
      view={view}
      disabled={disabled}
      onShow={() => void start()}
      onOpen={open}
      onOpenApp={onOpenApp}
      onCancel={cancel}
      onRetry={() => void start()}
    />
  )
}
