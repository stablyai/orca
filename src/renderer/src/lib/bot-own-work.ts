// Each agent's own work as its host classes it for this reader (`bots.chats.own`): its side chats, and
// the work that is someone else's. Read once per host for every agent's row (then only for the agents
// a change names). Every status count of an agent reads it through here, so it shows only the
// reader's own work; lists and opening don't, and show everyone's.
import { useMemo } from 'react'
import type { BotRowLineChat } from '../../../shared/bots/bot-row-line'
import {
  botOthersWorkScope,
  botStatusWorkers,
  type BotOthersWork,
  type BotOthersWorkScope
} from '../../../shared/bots/bot-others-work'
import { BOT_CHATS_OWN_MAX_IDS } from '../../../shared/rpc-contract/bots-params'
import type { Worktree } from '../../../shared/worktree/types'
import { createBotHostPerBotRead } from './bot-host-per-bot-read'
import type { BotRef } from './bot-hosts'

export type BotOwnWork = {
  /** Its own side chats; undefined when it has none. */
  chats?: readonly BotRowLineChat[]
  /** Its work that is someone else's; undefined when none, and from an older host. */
  others?: BotOthersWork
}

type Answer = {
  chats: Record<string, BotRowLineChat[]>
  othersWork?: Record<string, BotOthersWork>
}

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

const ownWork = createBotHostPerBotRead<BotOwnWork, Answer>({
  method: 'bots.chats.own',
  // A chat's record (created, renamed, ended), a thread link turning it into a thread, or a worker.
  kinds: ['chats', 'threads', 'bot', 'workers'],
  pick: (answer) => {
    const ids = new Set([...Object.keys(answer.chats), ...Object.keys(answer.othersWork ?? {})])
    return Object.fromEntries(
      [...ids].map((id) => [id, { chats: answer.chats[id], others: answer.othersWork?.[id] }])
    )
  },
  same: (a, b) => sameJson(a.chats, b.chats) && sameJson(a.others, b.others),
  scoped: { maxIds: BOT_CHATS_OWN_MAX_IDS }
})

/** Undefined until read, and from a host without the method. */
export function useBotOwnChats(bot: BotRef | null): readonly BotRowLineChat[] | undefined {
  return ownWork.useValue(bot)?.chats
}

/** The bot's side chats (a host lists only bots that have some); undefined while not known for
 *  sure: unanswered, failed, a change still being read, or nothing listening. Never starts a read. */
export function readBotOwnChats(bot: BotRef): readonly BotRowLineChat[] | undefined {
  const read = ownWork.peek(bot)
  return read && (read.value?.chats ?? [])
}

/** What of the agent's work is someone else's, for its status to leave out. */
export function useBotOthersWorkScope(bot: BotRef | null): BotOthersWorkScope {
  const others = ownWork.useValue(bot)?.others
  return useMemo(() => botOthersWorkScope(others), [others])
}

const placeOf = (worker: Pick<Worktree, 'id' | 'hostId'>) => ({
  id: worker.id,
  hostId: worker.hostId
})

/** The workers among `workers` whose status the agent shows its reader (`botStatusWorkers`). */
export function useBotStatusWorkers<W extends Pick<Worktree, 'id' | 'hostId'>>(
  bot: BotRef,
  workers: readonly W[]
): readonly W[] {
  const scope = useBotOthersWorkScope(bot)
  return useMemo(
    () => botStatusWorkers(workers, placeOf, bot.hostId, scope),
    [workers, bot.hostId, scope]
  )
}

/** `useBotStatusWorkers` for many agents at once, each with its workers. */
export function useBotsStatusWorkers<W extends Pick<Worktree, 'id' | 'hostId'>>(
  entries: readonly { bot: BotRef | null; workers: readonly W[] }[]
): (readonly W[])[] {
  const all = ownWork.useAll()
  return useMemo(
    () =>
      entries.map(({ bot, workers }) =>
        bot
          ? botStatusWorkers(
              workers,
              placeOf,
              bot.hostId,
              botOthersWorkScope(all.get(bot.hostId)?.[bot.id]?.others)
            )
          : workers
      ),
    [entries, all]
  )
}
