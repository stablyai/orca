import { useMemo, useState, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import { applyBotUpdates, type BotUpdateParams } from '#shared/rpc-contract/bots-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botUpdate, type SheetBot } from '../core/bot-sheet-operations'
import { readListedHostBots } from '../core/host-bot-store'
import type { RouteBot } from '../panel/use-route-bot'

type Updates = BotUpdateParams['updates']
/** A change worked out on the bot it applies to: the drawn one for the screen, the saved one for the host. */
type Change = (bot: SheetBot) => Updates

/** Plain switches and picks. Another agent, a connector or a person has the page held until the host has it. */
const DRAWN_AT_ONCE: ReadonlySet<string> = new Set<keyof Updates>([
  'paused',
  'notifications',
  'itemsStale',
  'permissionMode',
  'codeWork',
  'questions',
  'lookAround',
  'tidyUp'
])

/** The bot as its host will save it; the phone's copy lacks what the save itself never reads. */
const withChange = (bot: SheetBot, change: Change): SheetBot =>
  applyBotUpdates(
    {
      ...bot,
      hostId: 'local',
      createdAt: bot.createdAt ?? 0,
      updatedAt: bot.updatedAt ?? 0
    },
    change(bot)
  )

/** Each bot's last save, by its host and id, for the app session: one at a time, so a later save builds on
 *  what the host took and no older reply lands over a newer one, also after Settings closes and reopens. */
const lastSaves = new Map<string, Promise<boolean>>()
/** The changes each of them is still sending, so a page opened again meanwhile draws them too. */
const sendingChanges = new Map<string, readonly Change[]>()
const NO_CHANGES: readonly Change[] = []
const listeners = createListenerSet()

function changeSending(key: string, next: (held: readonly Change[]) => readonly Change[]): void {
  const changes = next(sendingChanges.get(key) ?? NO_CHANGES)
  if (changes.length > 0) {
    sendingChanges.set(key, changes)
  } else {
    sendingChanges.delete(key)
  }
  listeners.notify()
}

/** The bot with its plain changes drawn from the tap, and their saves. One the host refuses is taken off
 *  again. `saving` is a change the page waits for. */
export function useBotSettingSaves({
  client,
  routeBot: { bot: saved, applyBot, hostKey },
  onFailed
}: {
  client: RpcClient | null
  routeBot: Pick<RouteBot, 'bot' | 'applyBot' | 'hostKey'>
  onFailed: (error: unknown, updates: Updates) => void
}) {
  const [saving, setSaving] = useState(false)
  const key = `${hostKey}\n${saved.id}`
  const readSending = () => sendingChanges.get(key) ?? NO_CHANGES
  const sending = useSyncExternalStore(listeners.subscribe, readSending, readSending)
  const bot = useMemo(() => sending.reduce(withChange, saved), [saved, sending])

  const send = (host: RpcClient, change: Change): Promise<boolean> => {
    const sent = (lastSaves.get(key) ?? Promise.resolve()).then(async () => {
      const updates = change(readListedHostBots(hostKey).find(({ id }) => id === saved.id) ?? saved)
      try {
        const reply = botUpdate.interpret(
          await botUpdate.request(
            host,
            { botId: saved.id, updates },
            { failWhenDisconnected: true }
          )
        )
        applyBot(reply.bot)
        return true
      } catch (error) {
        onFailed(error, updates)
        return false
      }
    })
    lastSaves.set(key, sent)
    void sent.then(() => lastSaves.get(key) === sent && lastSaves.delete(key))
    return sent
  }

  const draw = async (change: Change): Promise<boolean> => {
    if (!client) {
      return false
    }
    changeSending(key, (held) => [...held, change])
    const ok = await send(client, change)
    changeSending(key, (held) => held.filter((entry) => entry !== change))
    return ok
  }

  const save = async (updates: Updates): Promise<boolean> => {
    if (Object.keys(updates).every((key) => DRAWN_AT_ONCE.has(key))) {
      return draw(() => updates)
    }
    if (!client) {
      return false
    }
    setSaving(true)
    const ok = await send(client, () => updates)
    setSaving(false)
    return ok
  }

  return { bot, saving, setSaving, save, draw }
}
