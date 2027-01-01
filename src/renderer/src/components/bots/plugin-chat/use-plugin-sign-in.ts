import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import type { botPluginCalls } from '@/lib/bot-connector-host-calls'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'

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
    // One at a time, so that no older news comes after the one an answer brought.
    let isBusy = false
    const read = async (): Promise<void> => {
      if (isBusy) {
        return
      }
      isBusy = true
      const { answer } = line.current
      line.current.answer = undefined
      const news = await calls.signIn({ botId, signIn, ...(answer ? { answer } : {}) })
      if (news.ok) {
        tell(news.value)
        // Once it is over there is nothing more to read.
        isBusy = news.value.status !== 'signing-in'
        if (line.current.answer) {
          void read()
        }
      } else {
        line.current.answer = line.current.answer ?? answer
        isBusy = false
      }
    }
    const stop = installWindowVisibilityInterval({ intervalMs: POLL_MS, run: read })
    line.current = { readNow: () => void read() }
    void read()
    return () => {
      stop()
      void calls.stopSignIn({ botId, signIn })
    }
  }, [botId, calls, signIn])
  return useCallback((ask, typed) => {
    line.current.answer = { ask, typed }
    line.current.readNow?.()
  }, [])
}
