// A bot connected by token waits for its owner to send the pair code; polls until they did.
import { useEffect, type Dispatch } from 'react'
import type { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import type { Bot } from '#shared/bot-types'
import { telegramClaimGone, type TelegramSetupAction } from './telegram-setup-step'

const POLL_MS = 2_000

export function useTelegramClaimPoll(
  hostId: Bot['hostId'],
  calls: ReturnType<typeof botTelegramCalls>,
  /** Null while no code waits to be sent. */
  claimBotId: string | null,
  dispatch: Dispatch<TelegramSetupAction>
): void {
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
        void refreshBotTelegram(hostId)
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
  }, [claimBotId, hostId, calls, dispatch])
}
