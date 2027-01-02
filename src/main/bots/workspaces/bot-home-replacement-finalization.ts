import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { Bot } from '#shared/bot-types'
import {
  botHome,
  botHomeAgent,
  botHomeKey,
  botHomes,
  type BotHomeOf
} from '#shared/bots/chats/bot-home-of'
import type { BotChatDependencies, BotChatHost } from '../chats/bot-chat-session'
import { carryQueuedMessages } from '../chats/bot-chat-queued-carry'
import { nameNewHome } from './bot-home-chat-name'

export function homeHandoff(bot: Bot, of: BotHomeOf) {
  const receipt = bot.homeHandoffs?.[botHomeKey(of)]
  return receipt && receipt.sessionId === botHome(bot, of) ? receipt : undefined
}

export function requireHomeHandoffComplete(bot: Bot, of: BotHomeOf): void {
  const receipt = homeHandoff(bot, of)
  if (receipt && receipt.stage < 4) {
    throw new Error('bot_home_finalization_pending')
  }
}

export function requireSessionHandoffComplete(bot: Bot, sessionId: string): void {
  const home = botHomes(bot).find((entry) => entry.sessionId === sessionId)
  if (home) {
    requireHomeHandoffComplete(bot, home.of)
  }
}

export function sessionHandoffPending(bot: Bot, sessionId: string): boolean {
  const home = botHomes(bot).find((entry) => entry.sessionId === sessionId)
  const receipt = home ? homeHandoff(bot, home.of) : undefined
  return receipt !== undefined && receipt.stage < 4
}

export async function finishHomeHandoff(
  deps: Pick<BotChatDependencies, 'bots' | 'handOverRuns' | 'moveRunChat' | 'dropUnreadMail'>,
  host: BotChatHost,
  bot: Bot,
  of: BotHomeOf,
  receipt: NonNullable<ReturnType<typeof homeHandoff>>
): Promise<RpcResultByMethod['bots.chat.reset']> {
  // One finalizer per Home at a time, whoever holds which lock: a second overlapping run would
  // write its own lower stage over the first's completed one and run its steps twice.
  const key = `${bot.id}:${botHomeKey(of)}`
  const running = finalizationsInFlight.get(key)
  if (running) {
    return running
  }
  const work = finishHomeHandoffNow(deps, host, bot, of, receipt).finally(() => {
    if (finalizationsInFlight.get(key) === work) {
      finalizationsInFlight.delete(key)
    }
  })
  finalizationsInFlight.set(key, work)
  return work
}

const finalizationsInFlight = new Map<string, Promise<RpcResultByMethod['bots.chat.reset']>>()

async function finishHomeHandoffNow(
  deps: Pick<BotChatDependencies, 'bots' | 'handOverRuns' | 'moveRunChat' | 'dropUnreadMail'>,
  host: BotChatHost,
  bot: Bot,
  of: BotHomeOf,
  receipt: NonNullable<ReturnType<typeof homeHandoff>>
): Promise<RpcResultByMethod['bots.chat.reset']> {
  const { replaced, sessionId, context, replacedRoot } = receipt
  const destination = () => {
    const current = deps.bots.list().find((entry) => entry.id === bot.id)
    if (!current || botHome(current, of) !== sessionId) {
      throw new Error('bot_home_changed')
    }
    return current
  }
  const steps = [
    () =>
      carryQueuedMessages(host, replaced, sessionId, deps.moveRunChat, {
        retryOnFailure: true,
        expectedContext: context,
        assertDestination: destination
      }),
    () => deps.handOverRuns?.(bot, of, replaced, sessionId),
    async () => {
      await deps.dropUnreadMail(bot, replaced)
      if (replacedRoot && replacedRoot !== replaced) {
        await deps.dropUnreadMail(bot, replacedRoot)
      }
    },
    () => nameNewHome(host, bot, of, sessionId, replaced)
  ]
  let queueRetained = receipt.queueRetained
  try {
    for (let stage = receipt.stage; stage < steps.length; stage++) {
      const current = destination()
      const result = await steps[stage]()
      if (stage === 0 && result === true) {
        queueRetained = true
      }
      await deps.bots.setHome(bot.id, of, {
        sessionId,
        agent: botHomeAgent(current, of) ?? current.agent,
        handoff: { ...receipt, stage: stage + 1, queueRetained }
      })
    }
    return queueRetained ? { sessionId, queueRetained } : { sessionId }
  } catch (error) {
    console.warn('[bots] Home Chat handoff is pending:', error)
    return {
      sessionId,
      finalizationPending: true as const,
      ...(queueRetained ? { queueRetained } : {})
    }
  }
}

export async function resumeHomeHandoff(
  deps: Parameters<typeof finishHomeHandoff>[0] & Pick<BotChatDependencies, 'holdQuestions'>,
  host: BotChatHost,
  bot: Bot,
  of: BotHomeOf,
  receipt: NonNullable<ReturnType<typeof homeHandoff>>
) {
  const release = receipt.replaced ? deps.holdQuestions?.(receipt.replaced) : undefined
  try {
    return await finishHomeHandoff(deps, host, bot, of, receipt)
  } finally {
    release?.()
  }
}
