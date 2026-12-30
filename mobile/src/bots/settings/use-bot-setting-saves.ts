import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  applyBotUpdates,
  type BotUpdateParams
} from '../../../../src/shared/rpc-contract/bots-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botUpdate, type SheetBot } from '../core/bot-sheet-operations'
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

/** The bot with its plain changes drawn from the tap, and their saves. One the host refuses is taken off
 *  again. `saving` is a change the page waits for. */
export function useBotSettingSaves({
  client,
  routeBot: { bot: saved, applyBot },
  onFailed
}: {
  client: RpcClient | null
  routeBot: Pick<RouteBot, 'bot' | 'applyBot'>
  onFailed: (error: unknown, updates: Updates) => void
}) {
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState<readonly Change[]>([])
  const bot = useMemo(() => sending.reduce(withChange, saved), [saved, sending])
  const latest = useRef(saved)
  useLayoutEffect(() => {
    latest.current = saved
  }, [saved])
  // One at a time: a later save builds on what the host took, and no older reply lands over a newer one.
  const last = useRef<Promise<unknown>>(Promise.resolve())

  const send = (host: RpcClient, change: Change): Promise<boolean> => {
    const sent = last.current.then(async () => {
      const updates = change(latest.current)
      try {
        const reply = botUpdate.interpret(
          await botUpdate.request(
            host,
            { botId: saved.id, updates },
            { failWhenDisconnected: true }
          )
        )
        latest.current = reply.bot
        applyBot(reply.bot)
        return true
      } catch (error) {
        onFailed(error, updates)
        return false
      }
    })
    last.current = sent
    return sent
  }

  const draw = async (change: Change): Promise<boolean> => {
    if (!client) {
      return false
    }
    setSending((current) => [...current, change])
    const ok = await send(client, change)
    setSending((current) => current.filter((entry) => entry !== change))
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
