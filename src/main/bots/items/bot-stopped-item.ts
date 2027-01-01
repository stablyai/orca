// Eligible stale In-progress items for a chat's batched digest (`botIdleItemsNote`).
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { type BotItem, isBotItemLive } from '#shared/bots/items/bot-items'
import { BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_MS } from '#shared/bots/settings/bot-system-wake-policy'
import type { BotAgent } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { botItemTitleInTurn } from '../chats/bot-active-work'
import type { BotIdleDigestItem } from './bot-idle-items-digest'
import { type BotItemAccess, botItemListScope } from './bot-item-access'
import type { BotItemsRemote } from './bot-items-ops'
import { isMailToActOn, itemUidsInMail, mailItemUids } from './bot-item-report-fact'

/** Read at once: whether a worker or reminder is really behind one is told apart only afterwards. */
const READ = 48
const LIVE_WORKERS = 2_000

/** `items`: all eligible stale In-progress items oldest-first. `again`: stops refreshed by reports. */
export type ReadStoppedItem = (said: readonly number[]) => Promise<{
  items: readonly BotIdleDigestItem[]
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
      now?: () => number
      cooldownMs?: number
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
      return { items: [], again: [] }
    }
    const scope = { botId: turn.botId, ...botItemListScope(turn.access) }
    const chats = await botItems.store().chatsWithWork(scope)
    const route = routeFrom(chats.map((chatId) => ({ chatId })))
    const chatIds = chats.filter((chatId) => route?.(chatId) === turn.sessionId)
    if (chatIds.length === 0) {
      return { items: [], again: [] }
    }
    const now = (turn.now ?? Date.now)()
    const cooldownMs = turn.cooldownMs ?? BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_MS
    const staleBefore = cooldownMs > 0 ? now - cooldownMs : undefined
    const query = {
      ...scope,
      chatIds,
      now,
      ...(staleBefore !== undefined ? { staleBefore } : {}),
      limit: READ
    }
    const eligibleStopped = async (
      rows: Awaited<ReturnType<BotItemsRemote['stopped']>>
    ): Promise<BotIdleDigestItem[]> => {
      if (rows.length === 0) {
        return []
      }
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
          touchedAt: Math.max(
            rows[n].at,
            item.lastActivityAt,
            ...item.links.map((link) => (link.kind === 'dispatch' ? (link.settledAt ?? 0) : 0))
          )
        }))
        .filter(
          ({ item, touchedAt }) =>
            item.status === 'working' &&
            !isBotItemLive(item) &&
            !item.links.some((link) => link.kind === 'automation' && link.active) &&
            (cooldownMs <= 0 || now - touchedAt >= cooldownMs)
        )
        .toSorted(
          (a, b) => a.touchedAt - b.touchedAt || a.stop - b.stop || a.item.number - b.item.number
        )
      const inMail = stopped.length > 0 ? await itemUidsInMail(db, turn.from, stopped) : []
      return stopped
        .filter(({ uid }) => !inMail.includes(uid))
        .map(({ stop, item, touchedAt }) => ({
          stop,
          number: item.number,
          title: botItemTitleInTurn(item.title, turn.agent),
          status: 'working' as const,
          touchedAt
        }))
    }
    const rows = await botItems.store().stopped({
      ...query,
      said,
      again: mailItemUids(db, turn.from, true),
      live: []
    })
    const again = rows.flatMap(({ stop }) => (said.includes(stop) ? [stop] : []))
    let eligible = await eligibleStopped(rows)
    if (eligible.length === 0 && rows.length === READ) {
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
      eligible = await eligibleStopped(rest)
    }
    return { items: eligible, again }
  }
