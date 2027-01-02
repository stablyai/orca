// What New bot asks the chosen computer: its agent choices, and its Orca account.
import * as z from 'zod'
import {
  forgetSettledBotOfferRead,
  sharedBotOfferRead,
  type BotOfferReadEntry
} from '#shared/bots/requests/bot-offer-agent-read-cache'
import type { BotNewChatAgent } from '#shared/bots/settings/bot-agent-choices'
import { BOT_AGENTS, BOT_NEW_AGENT_PRIORITY, isBotAgent, type BotAgent } from '#shared/bot-types'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { readMobileRegisteredAgents } from '../../session/native-chat/agent-session/use-mobile-registered-agent'
import { readAcrossReconnect } from '../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const botAgentChoicesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.agent-choices',
    method: 'bots.agentChoices',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-agent-choices',
      z
        .looseObject({
          // A teammate's share connection is answered only `newChatAgents`.
          agents: z.array(z.string()).optional(),
          defaultAgent: z.unknown().optional(),
          unavailable: z.record(z.string(), z.string()).optional().catch(undefined),
          newChatAgents: z
            .array(z.looseObject({ agent: z.string(), unavailable: z.string().optional() }))
            .optional()
            .catch(undefined)
        })
        .transform(({ agents, defaultAgent, unavailable, newChatAgents }): NewBotAgentChoices => {
          const newChat = newChatAgents
            ? {
                newChatAgents: newChatAgents.map(({ agent, unavailable: reason }) => ({
                  agent,
                  ...(reason ? { unavailable: reason } : {})
                }))
              }
            : {}
          if (!agents) {
            return { agents: [...BOT_AGENTS], failed: true, ...newChat }
          }
          const knownBuiltIn: BotAgent[] = BOT_AGENTS.filter((agent) => agents.includes(agent))
          const customAgents = agents.filter(
            (agent): agent is BotAgent => !knownBuiltIn.includes(agent) && isBotAgent(agent)
          )
          const known = [...knownBuiltIn, ...customAgents]
          // An older host sends no default: pick as the host's New bot does, not by display order.
          const picked =
            known.find((agent) => agent === defaultAgent) ??
            BOT_NEW_AGENT_PRIORITY.find((agent) => known.includes(agent)) ??
            known[0]
          return {
            agents: known,
            defaultAgent: picked,
            unavailable: Object.fromEntries(
              BOT_AGENTS.flatMap((agent) =>
                unavailable?.[agent] === undefined ? [] : [[agent, unavailable[agent]]]
              )
            ),
            ...newChat
          }
        })
    )
  })
)

export type NewBotAgentChoices = {
  agents: BotAgent[]
  /** The agent the host's own New bot picks first; an older host's is inferred the same way. */
  defaultAgent?: BotAgent
  /** The host couldn't say what New bot offers; `agents` is then every agent. */
  failed?: true
  /** Why each agent the host can't run as it is now can't (one among `agents` it would only
   *  install first included): its New bot reason, `off` when turned off. Older hosts don't say. */
  unavailable?: Partial<Record<BotAgent, string>>
  /** What the host's + menu offers for a new chat (`hostNewChatAgents`): only the agents enabled
   *  there, each unavailable one with why, a newer host's agent this build can't name included.
   *  Older hosts don't say. */
  newChatAgents?: BotNewChatAgent<string, string>[]
}

/** The agents the host's own New bot offers there. A host that can't say (an older build, a failed
 *  read) keeps every agent, as the desktop keeps a failed check choosable. */
export async function readNewBotAgentChoices(
  client: RpcClient,
  signal?: AbortSignal
): Promise<NewBotAgentChoices> {
  try {
    const response = signal
      ? await readAcrossReconnect(client, () => botAgentChoicesRead.request(client), signal)
      : await botAgentChoicesRead.request(client)
    const choices = botAgentChoicesRead.interpret(response)
    if (choices.agents.some((agent) => !isTuiAgent(agent))) {
      // Names the computer's custom agents before a list of them shows.
      await readMobileRegisteredAgents(client)
    }
    return choices
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return { agents: [...BOT_AGENTS], failed: true }
  }
}

const offerChoiceReads = new WeakMap<RpcClient, BotOfferReadEntry<NewBotAgentChoices>>()

/** The computer's New bot agent choices for offer cards, read once for all of them; a card already
 *  `ready` shares a failed read too. */
export function readOfferAgentChoices(
  client: RpcClient,
  ready = false
): Promise<NewBotAgentChoices> {
  return sharedBotOfferRead(
    offerChoiceReads,
    client,
    () => readNewBotAgentChoices(client),
    (choices) => !choices.failed,
    Date.now,
    ready
  )
}

/** Drops the kept answer when it is still the specific settled `stale` answer. */
export function forgetOfferAgentChoices(client: RpcClient, stale: NewBotAgentChoices): void {
  forgetSettledBotOfferRead(offerChoiceReads, client, stale)
}

export async function readBotAgentChoices(
  client: RpcClient,
  signal?: AbortSignal
): Promise<BotAgent[]> {
  return (await readNewBotAgentChoices(client, signal)).agents
}

/** The agents the host's + menu offers a side chat with a bot on `ownAgent`; null when the host
 *  can't say. A host older than that list gives those New bot can start there as they are, leaving
 *  out one turned off or one that would install first, but not the bot's own unless it is turned
 *  off; the oldest, which don't say why, give New bot's list. */
export async function readHostNewChatAgents(
  client: RpcClient,
  ownAgent: string,
  signal?: AbortSignal
): Promise<BotNewChatAgent<string, string>[] | null> {
  const choices = await readNewBotAgentChoices(client, signal)
  if (choices.newChatAgents) {
    return choices.newChatAgents
  }
  if (choices.failed) {
    return null
  }
  const startable = choices.agents.flatMap((agent) =>
    choices.unavailable?.[agent] === undefined ? [{ agent }] : []
  )
  const ownOff = isBotAgent(ownAgent) && choices.unavailable?.[ownAgent] === 'off'
  return ownOff || startable.some(({ agent }) => agent === ownAgent)
    ? startable
    : [{ agent: ownAgent }, ...startable]
}

const orcaAccountStatusRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orca-account.status',
    method: 'orcaAccount.status',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'orca-account-status',
      z.looseObject({ state: z.string(), email: z.string().optional() })
    )
  })
)

/** The host's Orca sign-in, as its status says it; null when it can't say (an older host, a failed read). */
export async function readOrcaAccount(
  client: RpcClient,
  signal?: AbortSignal
): Promise<{ state: string; email?: string } | null> {
  try {
    const response = signal
      ? await readAcrossReconnect(client, () => orcaAccountStatusRead.request(client), signal)
      : await orcaAccountStatusRead.request(client)
    return orcaAccountStatusRead.interpret(response)
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return null
  }
}

/** The account a host is signed in to, or null when it isn't (or can't say). */
export async function readSignedInEmail(
  client: RpcClient,
  signal?: AbortSignal
): Promise<string | null> {
  const account = await readOrcaAccount(client, signal)
  return account?.state === 'signed-in' && account.email ? account.email : null
}
