import type { QueryClient } from '@tanstack/react-query'
import { botUpdate } from '../../bots/core/bot-sheet-operations'
import type { PhoneBot } from '../../bots/core/host-bots-operations'
import { hostScopeKey } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotsQuery, type HomeComputerBots } from './home-bots-query'

export type BotRow = Extract<HomeBotRow, { kind: 'bot' }>

/** Pauses or resumes a bot from its row, which changes at once and goes back if its computer refuses. */
export async function setHomeBotPaused(
  row: BotRow,
  paused: boolean,
  client: RpcClient,
  queryClient: QueryClient
): Promise<void> {
  const filter = { queryKey: [...hostScopeKey(row.pairedHostId), homeBotsQuery.family] }
  const show = (next: Pick<PhoneBot, 'paused'>) =>
    queryClient.setQueriesData<HomeComputerBots>(filter, (read) =>
      read ? withBot(read, row, next) : read
    )
  // A read already on its way would put the old state back.
  await queryClient.cancelQueries(filter)
  show({ paused })
  try {
    const reply = await botUpdate.request(
      client,
      { botId: row.bot.id, updates: { paused } },
      { failWhenDisconnected: true }
    )
    show(botUpdate.interpret(reply).bot)
  } catch (error) {
    show({ paused: !paused })
    throw error
  } finally {
    void queryClient.invalidateQueries(filter)
  }
}

function withBot(
  read: HomeComputerBots,
  row: BotRow,
  next: Pick<PhoneBot, 'paused'>
): HomeComputerBots {
  return {
    ...read,
    answers: read.answers.map((entry) =>
      entry.key === row.computerKey && entry.answer.kind === 'bots'
        ? {
            ...entry,
            answer: {
              ...entry.answer,
              bots: entry.answer.bots.map((bot) =>
                bot.id === row.bot.id ? { ...bot, paused: next.paused } : bot
              )
            }
          }
        : entry
    )
  }
}
