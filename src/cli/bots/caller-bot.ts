import type { BotRosterEntry } from '#shared/bot-roster'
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
