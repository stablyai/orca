// Which of a chat's items the next turn Orca starts says has stopped (`botIdleItemsNote`).
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { type BotItem, isBotItemLive } from '#shared/bots/items/bot-items'
import type { BotAgent } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botItemTitleInTurn } from '../chats/bot-active-work'
import { type BotItemAccess, botItemListScope } from './bot-item-access'
import { itemUidsInMail, mailedItemEvents, mailItemUids } from './bot-item-report-fact'

/** Read at most; more only when the longest stopped still have a worker or reminder behind them. */
const READ = 48
const VIEWED_AT_ONCE = 12

/** `next`: the longest stopped not among `said`. `again`: of those, what a worker's report since makes new. */
export type ReadStoppedItem = (said: readonly number[]) => Promise<{
  next: { stop: number; number: number; title: string; status: 'Waiting' | 'In progress' } | null
  again: readonly number[]
}>

const workersOf = (item: Pick<BotItem, 'links'>): string[] =>
  item.links.flatMap((link) => (link.kind === 'dispatch' ? [link.latest ?? link.ref] : []))

export const readStoppedItem =
  (
    runtime: OrcaRuntimeService,
    turn: {
      botId: string
      sessionId: string
      access: BotItemAccess
      agent: BotAgent | undefined
      from: AgentMessageSource | undefined
    },
    /** The chat each of these chats' items belong to now. */
    routeFrom: (
      items: readonly { chatId: string }[]
    ) => ((chatId: string) => string | null) | undefined
  ): ReadStoppedItem =>
  async (said) => {
    const { botItems } = runtime.parts.bots
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const scope = { botId: turn.botId, ...botItemListScope(turn.access) }
    const chats = await botItems.store().chatsWithWork(scope, mailedItemEvents(db, turn.from))
    const route = routeFrom(chats.map((chatId) => ({ chatId })))
    const chatIds = chats.filter((chatId) => route?.(chatId) === turn.sessionId)
    if (chatIds.length === 0) {
      return { next: null, again: [] }
    }
    const rows = await botItems.store().stopped({
      ...scope,
      chatIds,
      said,
      again: mailItemUids(db, turn.from, true),
      now: Date.now(),
      limit: READ
    })
    const again = rows.flatMap(({ stop }) => (said.includes(stop) ? [stop] : []))
    for (let from = 0; from < rows.length; from += VIEWED_AT_ONCE) {
      const part = rows.slice(from, from + VIEWED_AT_ONCE)
      const views = await botItems.views(
        part.map(({ item }) => item),
        true
      )
      const stopped = views
        .map((item, n) => ({
          uid: item.uid,
          item,
          stop: part[n].stop,
          workers: workersOf(item),
          at: Math.max(
            part[n].at,
            ...item.links.map((link) => (link.kind === 'dispatch' ? (link.settledAt ?? 0) : 0))
          )
        }))
        .filter(
          ({ item }) =>
            !isBotItemLive(item) &&
            !item.links.some((link) => link.kind === 'automation' && link.active)
        )
        .toSorted((a, b) => a.at - b.at)
      const inMail = stopped.length > 0 ? await itemUidsInMail(db, turn.from, stopped) : []
      const next = stopped.find(({ uid }) => !inMail.includes(uid))
      if (next) {
        const { number, title, status } = next.item
        return {
          next: {
            stop: next.stop,
            number,
            title: botItemTitleInTurn(title, turn.agent),
            status: status === 'waiting' ? 'Waiting' : 'In progress'
          },
          again
        }
      }
    }
    return { next: null, again }
  }
