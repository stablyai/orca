import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import type { botPluginCalls } from '@/lib/bot-connector-host-calls'

const POLL_MS = 1_000

type Calls = ReturnType<typeof botPluginCalls>
type Answer = { ask: string; typed: Record<string, string> }
type News = Extract<Awaited<ReturnType<Calls['signIn']>>, { ok: true }>['value']

/** Follows a sign-in until it is over, and ends it with the window. Returns what sends the owner's
 *  answer. `onNews` also hears what came after the window was closed. */
export function usePluginSignIn(
  calls: Calls,
  botId: string,
  signIn: string | null,
  onNews: (news: News) => void
): (ask: string, typed: Record<string, string>) => void {
  const tell = useEffectEvent(onNews)
  const line = useRef<{ answer?: Answer; readNow?: () => void }>({})
  useEffect(() => {
    if (!signIn) {
      return undefined
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let alive = true
    let reading = false
    // One at a time, so that no older news comes after the one an answer brought.
    const read = async (): Promise<void> => {
      clearTimeout(timer)
      if (reading) {
        return
      }
      reading = true
      const { answer } = line.current
      line.current.answer = undefined
      const news = await calls.signIn({ botId, signIn, ...(answer ? { answer } : {}) })
      reading = false
      if (news.ok) {
        tell(news.value)
      } else {
        line.current.answer = line.current.answer ?? answer
      }
      if (alive && !(news.ok && news.value.status !== 'signing-in')) {
        timer = setTimeout(() => void read(), news.ok && line.current.answer ? 0 : POLL_MS)
      }
    }
    line.current = { readNow: () => void read() }
    void read()
    return () => {
      alive = false
      clearTimeout(timer)
      void calls.stopSignIn({ botId, signIn })
    }
  }, [botId, calls, signIn])
  return useCallback((ask, typed) => {
    line.current.answer = { ask, typed }
    line.current.readNow?.()
  }, [])
}
