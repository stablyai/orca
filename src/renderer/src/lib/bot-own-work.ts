// Each agent's own work as its host classes it for this viewer (`bots.chats.own`): its side chats and
// the worker workspaces whose work is theirs. Read once per host for every agent's row (then only for
// the agents a change names). Every status count of an agent reads it, so it shows only the viewer's
// own work; lists don't, and show everyone's.
import { useMemo } from 'react'
import type { BotRowLineChat } from '../../../shared/bots/bot-row-line'
import { botStatusWorkers } from '../../../shared/bots/bot-status-workers'
import { BOT_CHATS_OWN_MAX_IDS } from '../../../shared/rpc-contract/bots-params'
import { createBotHostPerBotRead } from './bot-host-per-bot-read'
import type { BotRef } from './bot-hosts'

export type BotOwnWork = {
  /** Its own side chats; undefined when it has none. */
  chats?: readonly BotRowLineChat[]
  /** Its worker workspaces (by key) that are someone else's work; none from an older host. */
  othersWorkers?: readonly string[]
}

type Answer = { chats: Record<string, BotRowLineChat[]>; othersWorkers?: Record<string, string[]> }

const sameList = <T>(
  a: readonly T[] | undefined,
  b: readonly T[] | undefined,
  same: (x: T, y: T) => boolean
) =>
  a === b ||
  (a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => same(x, b[i]!)))

const ownWork = createBotHostPerBotRead<BotOwnWork, Answer>({
  method: 'bots.chats.own',
  // A chat's record (created, renamed, ended), a thread link turning it into a thread, or a worker.
  kinds: ['chats', 'threads', 'bot', 'workers'],
  pick: (answer) => {
    const ids = new Set([...Object.keys(answer.chats), ...Object.keys(answer.othersWorkers ?? {})])
    return Object.fromEntries(
      [...ids].map((id) => [
        id,
        { chats: answer.chats[id], othersWorkers: answer.othersWorkers?.[id] }
      ])
    )
  },
  same: (a, b) =>
    sameList(a.chats, b.chats, (x, y) => x.paneKey === y.paneKey && x.title === y.title) &&
    sameList(a.othersWorkers, b.othersWorkers, (x, y) => x === y),
  scoped: { maxIds: BOT_CHATS_OWN_MAX_IDS }
})

/** Undefined until read, and from a host without the method. */
export function useBotOwnChats(bot: BotRef | null): readonly BotRowLineChat[] | undefined {
  return ownWork.useValue(bot)?.chats
}

/** The workers among `workers` whose status the agent shows its viewer (`botStatusWorkers`). */
export function useBotStatusWorkers<W extends { id: string }>(
  bot: BotRef | null,
  workers: readonly W[]
): readonly W[] {
  const others = ownWork.useValue(bot)?.othersWorkers
  return useMemo(() => botStatusWorkers(workers, (worker) => worker.id, others), [workers, others])
}

/** `useBotStatusWorkers` for many agents at once, each with its workers. */
export function useBotsStatusWorkers<W extends { id: string }>(
  entries: readonly { bot: BotRef | null; workers: readonly W[] }[]
): (readonly W[])[] {
  const all = ownWork.useAll()
  return useMemo(
    () =>
      entries.map(({ bot, workers }) =>
        botStatusWorkers(
          workers,
          (worker) => worker.id,
          bot ? all.get(bot.hostId)?.[bot.id]?.othersWorkers : undefined
        )
      ),
    [entries, all]
  )
}
