import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botTemplateText } from '#shared/bots/create/bot-template-text'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botRefKey, callBotRpc, forEachBotHost, type BotRef } from '@/lib/bot-hosts'
import { createListenerSet } from '#shared/collections/listener-set'

// One list for every surface, keyed by botRefKey: each host reads each SOUL.md once per ask, however many chats show it.
let purposes: ReadonlyMap<string, string> = new Map()
let inFlight: Promise<void> | null = null
const listeners = createListenerSet()

const read = (): ReadonlyMap<string, string> => purposes

/** Ask the host again; asks already on their way are shared. */
export function refreshBotPurposes(): Promise<void> {
  inFlight ??= forEachBotHost(({ target }) =>
    callRuntimeRpc(target, 'bots.roster', { withoutChats: true })
  )
    .then((answers) => {
      purposes = new Map(
        answers.flatMap(({ host, value }) =>
          value.bots.flatMap((bot) =>
            bot.specialty ? [[botRefKey({ hostId: host.hostId, id: bot.id }), bot.specialty]] : []
          )
        )
      )
      listeners.notify()
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/** One bot's purpose read from its host now, null before it has one; rejects when the host can't say. */
export async function readBotPurpose(bot: BotRef): Promise<string | null> {
  const { bots } = await callBotRpc(bot, 'bots.roster', { withoutChats: true })
  const entry = bots.find(({ id }) => id === bot.id)
  if (!entry) {
    throw new Error('bot_not_on_roster')
  }
  return entry.specialty
}

/** What each bot is for (by botRefKey), from its SOUL.md, as last read; reading it is left to `refreshBotPurposes`. */
export function useKnownBotPurposes(): ReadonlyMap<string, string> {
  const t = useTranslate()
  const known = useSyncExternalStore(listeners.subscribe, read, read)
  // Why: a template's purpose is saved in English; it reads in the UI language until the owner rewrites it.
  return useMemo(
    () => new Map([...known].map(([key, purpose]) => [key, botTemplateText(purpose, t)])),
    [known, t]
  )
}

/** What each bot is for, read again on mount so an edit shows at once; empty until the host answers.
 *  `enabled` false skips the read. */
export function useBotPurposes(enabled = true): ReadonlyMap<string, string> {
  useEffect(() => {
    if (enabled) {
      void refreshBotPurposes()
    }
  }, [enabled])
  return useKnownBotPurposes()
}
