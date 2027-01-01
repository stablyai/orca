// Which of a chat's items the next turn Orca starts says has stopped (`botIdleItemsNote`).
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { type BotItem, isBotItemLive } from '#shared/bots/items/bot-items'
import type { BotAgent } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { botItemTitleInTurn } from '../chats/bot-active-work'
import { type BotItemAccess, botItemListScope } from './bot-item-access'
import type { BotItemsRemote } from './bot-items-ops'
import { isMailToActOn, itemUidsInMail, mailItemUids } from './bot-item-report-fact'

/** Read at once: whether a worker or reminder is really behind one is told apart only afterwards. */
const READ = 48
const LIVE_WORKERS = 2_000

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
    if (isMailToActOn(db, turn.from)) {
      return { next: null, again: [] }
    }
    const scope = { botId: turn.botId, ...botItemListScope(turn.access) }
    const chats = await botItems.store().chatsWithWork(scope)
    const route = routeFrom(chats.map((chatId) => ({ chatId })))
    const chatIds = chats.filter((chatId) => route?.(chatId) === turn.sessionId)
    if (chatIds.length === 0) {
      return { next: null, again: [] }
    }
    const query = { ...scope, chatIds, now: Date.now(), limit: READ }
    const firstStopped = async (rows: Awaited<ReturnType<BotItemsRemote['stopped']>>) => {
      const views = await botItems.views(
        rows.map(({ item }) => item),
        true
      )
      const stopped = views
        .map((item, n) => ({
          uid: item.uid,
          item,
          stop: rows[n].stop,
          workers: workersOf(item),
          at: Math.max(
            rows[n].at,
            ...item.links.map((link) => (link.kind === 'dispatch' ? (link.settledAt ?? 0) : 0))
          )
        }))
        .filter(
          ({ item }) =>
            (item.status === 'working' || item.status === 'waiting') &&
            !isBotItemLive(item) &&
            !item.links.some((link) => link.kind === 'automation' && link.active)
        )
        .toSorted((a, b) => a.at - b.at)
      const inMail = stopped.length > 0 ? await itemUidsInMail(db, turn.from, stopped) : []
      return stopped.find(({ uid }) => !inMail.includes(uid))
    }
    const rows = await botItems.store().stopped({
      ...query,
      said,
      again: mailItemUids(db, turn.from, true),
      live: []
    })
    const again = rows.flatMap(({ stop }) => (said.includes(stop) ? [stop] : []))
    let next = await firstStopped(rows)
    if (!next && rows.length === READ) {
      // Busy ones filled the read: once more among the rest, those that look live last.
      const workers = await orchestrationReader().read(db, 'unsettledDispatchChains', {
        limit: LIVE_WORKERS
      })
      const automations = runtime.parts.commands.automations.list().filter((a) => a.enabled)
      const rest = await botItems.store().stopped({
        ...query,
        said: [...said, ...rows.map(({ stop }) => stop)],
        again: [],
        live: [...workers, ...automations.map(({ id }) => id)]
      })
      next = await firstStopped(rest)
    }
    return {
      next: next
        ? {
            stop: next.stop,
            number: next.item.number,
            title: botItemTitleInTurn(next.item.title, turn.agent),
            status: next.item.status === 'waiting' ? 'Waiting' : 'In progress'
          }
        : null,
      again
    }
  }
