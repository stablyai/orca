// Whether a bot host read has landed, for the surfaces that show its loading and failure.
import { useCallback, useSyncExternalStore } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotHostRead, BotHostReadState } from './use-bot-host-read'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** Whether the read has landed for the bot, and a retry; reads only while `useBotHostRead` keeps it open. */
export function useBotHostReadState(
  read: BotHostRead<unknown>,
  bot: Bot | null
): {
  state: BotHostReadState
  refreshFailed: boolean
  /** A read landed since this surface opened: the value isn't only the kept one. */
  landed: boolean
  retry: () => void
} {
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const key = bot ? botRefKey(bot) : null
  const subscribe = useCallback(
    (listener: () => void) =>
      botId && hostId ? read.subscribe({ hostId, id: botId }, listener) : subscribeToNothing(),
    [read, botId, hostId]
  )
  const getState = useCallback(
    (): BotHostReadState => (key ? read.state(key) : 'loading'),
    [read, key]
  )
  const state = useSyncExternalStore(subscribe, getState, getState)
  const getRefreshFailed = useCallback(
    (): boolean => (key ? read.refreshFailed(key) : false),
    [read, key]
  )
  const refreshFailed = useSyncExternalStore(subscribe, getRefreshFailed, getRefreshFailed)
  const getLanded = useCallback((): boolean => (key ? read.landed(key) : false), [read, key])
  const landed = useSyncExternalStore(subscribe, getLanded, getLanded)
  const retry = useCallback(() => {
    if (botId && hostId) {
      read.request({ hostId, id: botId })
    }
  }, [read, botId, hostId])
  return { state, refreshFailed, landed, retry }
}

/** A scheduled, running or deferred read can leave an item list behind. */
export function useBotHostReadPending(read: BotHostRead<unknown>, bot: Bot | null): boolean {
  const key = bot ? botRefKey(bot) : null
  const getPending = useCallback((): boolean => (key ? read.pending(key) : false), [read, key])
  const subscribe = useCallback(
    (listener: () => void) => (key ? read.subscribePending(key, listener) : subscribeToNothing()),
    [read, key]
  )
  return useSyncExternalStore(subscribe, getPending, getPending)
}
