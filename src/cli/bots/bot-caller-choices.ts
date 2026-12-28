import type { BotRosterEntry } from '#shared/bot-roster'
import {
  BOT_WORK_CHOICE_DEFAULTS,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callerChat } from '../automations/automation-caller-chat'
import type { HandlerContext } from '../dispatch/dispatch'

/** The bot whose chat runs this command; null outside one, or when Orca can't say. */
export async function readCallerBot(
  client: HandlerContext['client']
): Promise<BotRosterEntry | null> {
  const chat = callerChat()
  if (!chat.callerSessionId || client.isRemote) {
    return null
  }
  const answer = await client
    .call<RpcResultByMethod['bots.roster']>(
      'bots.roster',
      { ...chat, withoutChats: true },
      { timeoutMs: 2_000 }
    )
    .catch(() => null)
  return answer?.result.bots.find((entry) => entry.self) ?? null
}

/** How that bot works; the unchanged ways for any other caller and an older host. */
export async function readCallerBotChoices(
  client: HandlerContext['client']
): Promise<BotWorkChoices> {
  return (await readCallerBot(client))?.choices ?? BOT_WORK_CHOICE_DEFAULTS
}
