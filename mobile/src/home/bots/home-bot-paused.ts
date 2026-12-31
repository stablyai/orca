import type { QueryClient } from '@tanstack/react-query'
import { botUpdate } from '../../bots/core/bot-sheet-operations'
import { hostScopeKey } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotsQuery, type HomeComputerBots } from './home-bots-query'

export type BotRow = Extract<HomeBotRow, { kind: 'bot' }>

/** Changes still waiting for their computer, by row, with the state the newest one it took left. */
const changing = new Map<
  string,
  { waiting: number; sent: number; confirmed: { turn: number; paused: boolean } }
>()

/** Pauses or resumes a bot from its row, which changes at once and goes back if its computer refuses. */
export async function setHomeBotPaused(
  row: BotRow,
  paused: boolean,
  client: RpcClient,
  queryClient: QueryClient
): Promise<void> {
  const filter = { queryKey: [...hostScopeKey(row.pairedHostId), homeBotsQuery.family] }
  const show = (next: boolean) =>
    queryClient.setQueriesData<HomeComputerBots>(filter, (read) =>
      read ? withBot(read, row, next) : read
    )
  const change = changing.get(row.key) ?? {
    waiting: 0,
    sent: 0,
    confirmed: { turn: 0, paused: row.bot.paused }
  }
  change.waiting += 1
  const turn = ++change.sent
  changing.set(row.key, change)
  try {
    // A read already on its way would put the old state back.
    await queryClient.cancelQueries(filter)
    show(paused)
    const reply = await botUpdate.request(
      client,
      { botId: row.bot.id, updates: { paused } },
      { failWhenDisconnected: true }
    )
    const { bot } = botUpdate.interpret(reply)
    // Replies can arrive out of order.
    if (turn > change.confirmed.turn) {
      change.confirmed = { turn, paused: bot.paused }
    }
  } finally {
    change.waiting -= 1
    // A newer change still waiting keeps what it shows.
    if (change.waiting === 0) {
      changing.delete(row.key)
      show(change.confirmed.paused)
      void queryClient.invalidateQueries(filter)
    }
  }
}

function withBot(read: HomeComputerBots, row: BotRow, paused: boolean): HomeComputerBots {
  return {
    ...read,
    answers: read.answers.map((entry) =>
      entry.key === row.computerKey && entry.answer.kind === 'bots'
        ? {
            ...entry,
            answer: {
              ...entry.answer,
              bots: entry.answer.bots.map((bot) =>
                bot.id === row.bot.id ? { ...bot, paused } : bot
              )
            }
          }
        : entry
    )
  }
}
