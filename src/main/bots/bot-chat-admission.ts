// A bot chat send that holds its lock only until the host admits the turn.
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { botNewChatSeedMessage } from '../../shared/bots/bot-new-chat-seed'
import { deliver } from './bot-chat-delivery'
import type { BotChatHost } from './bot-chat-session'

/** The host as a send sees it, and a promise that settles once that send is admitted. */
export function admittingHost(host: BotChatHost): {
  admitting: StructuredAgentTurnHost
  admission: Promise<void>
} {
  let admitted = (): void => {}
  const admission = new Promise<void>((resolve) => (admitted = resolve))
  return {
    admitting: {
      send: (...args) => host.send(...args).finally(admitted),
      waitForSendSettlement: (...args) => host.waitForSendSettlement(...args)
    },
    admission
  }
}

/** Sends a new Home Chat's handoff as its first turn and waits only for its admission: the agent's
 *  start and the turn settle after the caller lets go of the Home's lock, as for any send. */
export async function admitBotChatSeed(
  host: BotChatHost,
  botId: string,
  sessionId: string,
  seed: string,
  replaced: string | null
): Promise<void> {
  const { admitting, admission } = admittingHost(host)
  const delivered = deliver(
    host,
    admitting,
    botId,
    sessionId,
    botNewChatSeedMessage(seed, replaced)
  )
  delivered.catch((error: unknown) => {
    console.error('[bots] the new Home Chat did not take its handoff:', error)
  })
  await Promise.race([admission, delivered])
}
