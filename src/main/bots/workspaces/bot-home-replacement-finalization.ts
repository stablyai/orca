import { botHomeKey, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { BotChatDependencies } from '../chats/bot-chat-session'

export type PendingHomeReplacement = {
  replaced: string | null
  sessionId: string
  steps: (() => Promise<unknown>)[]
}

// RPC calls construct fresh lifecycle objects for the same controller.
const replacementsByController = new WeakMap<
  BotChatDependencies['bots'],
  Map<string, PendingHomeReplacement>
>()

export function botHomeReplacementFinalization(bots: BotChatDependencies['bots']) {
  const replacements =
    replacementsByController.get(bots) ?? new Map<string, PendingHomeReplacement>()
  replacementsByController.set(bots, replacements)
  const replacementKey = (botId: string, of: BotHomeOf) => `${botId}:${botHomeKey(of)}`
  const pendingReplacement = (botId: string, of: BotHomeOf) =>
    replacements.get(replacementKey(botId, of))

  const finishReplacement = async (
    botId: string,
    of: BotHomeOf,
    pending: PendingHomeReplacement
  ) => {
    const { sessionId, steps } = pending
    try {
      for (let step = steps[0]; step; step = steps[0]) {
        await step()
        steps.shift()
      }
      replacements.delete(replacementKey(botId, of))
      return { sessionId }
    } catch (error) {
      console.warn('[bots] could not finish replacing Home Chat:', error)
      return { sessionId, finalizationPending: true as const }
    }
  }

  const rememberReplacement = (botId: string, of: BotHomeOf, pending: PendingHomeReplacement) => {
    replacements.set(replacementKey(botId, of), pending)
  }

  return { pendingReplacement, rememberReplacement, finishReplacement }
}
