// Pending Telegram prompt cards follow the shared conversation seam.

import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { TelegramConversationTarget } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramStateStore } from './telegram-state-store'
import {
  postTelegramPrompt,
  retireTelegramPrompt,
  type PendingTelegramPrompt
} from './telegram-bridge-delivery'

export function clearTelegramTurns(turns: Map<string, number>, id?: string): void {
  for (const key of turns.keys()) {
    if (!id || key.startsWith(`telegram:${id}:`)) {
      turns.delete(key)
    }
  }
}

export async function handleTelegramPrompt(
  client: TelegramBotApiClient,
  target: TelegramConversationTarget,
  externalId: string,
  prompts: Map<string, PendingTelegramPrompt>,
  turns: Map<string, number>,
  stateStore: TelegramStateStore,
  event: ConversationEvent
): Promise<boolean> {
  if (event.kind === 'turn-started') {
    turns.set(externalId, Math.max(turns.get(externalId) ?? 0, event.at))
  }
  if (event.kind === 'turn-ended') {
    // A late end for an older turn must not retire the newer turn's live prompt.
    const latest = turns.get(externalId)
    if (latest === undefined || (event.turnId !== null && event.turnId >= latest)) {
      await retireTelegramPrompt(client, prompts, { externalId, closed: true })
    }
  }
  if (event.kind !== 'prompt') {
    return false
  }
  if (event.answered) {
    await retireTelegramPrompt(client, prompts, {
      externalId,
      promptId: event.prompt.promptId,
      answeredWith: event.answeredWith
    })
    return true
  }
  const same = Array.from(prompts.values()).some(
    (entry) => entry.externalId === externalId && entry.promptId === event.prompt.promptId
  )
  if (same) {
    return true
  }
  await retireTelegramPrompt(client, prompts, { externalId, closed: true })
  const posted = await postTelegramPrompt(client, target, externalId, event.prompt)
  if (posted) {
    prompts.set(posted.token, posted.entry)
    const { messageId } = posted.entry
    await stateStore.addMessageToThread(target.telegramBotId, externalId, messageId)
  }
  return true
}
