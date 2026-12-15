// A bot chat send that holds its lock only until the host admits the turn.
import { randomUUID } from 'node:crypto'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { botNewChatSeedMessage } from '../../shared/bots/bot-new-chat-seed'
import { deliver } from './bot-chat-delivery'
import type { BotChatHost } from './bot-chat-session'

type Sent = Awaited<ReturnType<BotChatHost['send']>>

/** The host as a send sees it, and a promise of that send's result once the host answers it;
 *  undefined when the send threw. */
export function admittingHost(host: BotChatHost): {
  admitting: StructuredAgentTurnHost
  admission: Promise<Sent | undefined>
} {
  let admitted = (_sent: Sent | undefined): void => {}
  const admission = new Promise<Sent | undefined>((resolve) => (admitted = resolve))
  return {
    admitting: {
      send: (...args) => {
        const sending = host.send(...args)
        sending.then(admitted, () => admitted(undefined))
        return sending
      },
      waitForSendSettlement: (...args) => host.waitForSendSettlement(...args)
    },
    admission
  }
}

/** Sends a new Home Chat's handoff as its first turn and waits only for its admission: the agent's
 *  start and the turn settle after the caller lets go of the Home's lock, as for any send. Throws
 *  when the chat refuses it. */
export async function admitBotChatSeed(
  host: BotChatHost,
  botId: string,
  sessionId: string,
  seed: string,
  replaced: string | null
): Promise<void> {
  const { admitting, admission } = admittingHost(host)
  const message = botNewChatSeedMessage(seed, replaced)
  const delivered = deliver(host, admitting, botId, sessionId, message)
  const outcome = delivered.then((sent) => sent.outcome)
  const first = await Promise.race([admission, outcome])
  // A send that threw rejects `outcome`; one past admission that fails later is only logged.
  const answer = first ?? (await outcome)
  const refusal =
    'ok' in answer
      ? answer.ok
        ? null
        : answer.refusal
      : answer.kind === 'refused'
        ? answer.refusal
        : null
  if (refusal) {
    throw new Error(`The new Home Chat started but did not take its handoff: ${refusal.message}`)
  }
  delivered.catch((error: unknown) => {
    console.error('[bots] the new Home Chat did not take its handoff:', error)
  })
}

/** A new Home's id, minted before it exists so a reset can hold its key, and its handoff as the
 *  first turn. `settled` hands back the shown Home, or throws a refused handoff, once the reset is done. */
export function botChatHandoff(
  host: BotChatHost,
  botId: string,
  seed: string | undefined,
  replaced: string | null
): {
  sessionId: string
  firstTurn?: (sessionId: string) => Promise<void>
  settled: (next: string) => string
} {
  let refused: unknown
  return {
    sessionId: randomUUID(),
    ...(seed
      ? {
          firstTurn: (sessionId: string) =>
            admitBotChatSeed(host, botId, sessionId, seed, replaced).catch((error: unknown) => {
              refused = error
            })
        }
      : {}),
    settled: (next) => {
      if (refused) {
        throw refused
      }
      return next
    }
  }
}
