import type { Bot } from '#shared/bot-types'
import { botLaunchSeedOptions } from '#shared/bots/chats/bot-launch'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { BotController } from '../core/bot-controller'

type Setup = Pick<Bot, 'agent' | 'launch'>
type Key = (typeof STRUCTURED_LAUNCH_SEED_OPTION_IDS)[number]
const pending = new WeakMap<BotController, Map<string, Set<Key>>>()

function changedKeys(before: Setup | undefined, after: Setup) {
  const previous = botLaunchSeedOptions(before?.launch)
  const next = botLaunchSeedOptions(after.launch)
  return STRUCTURED_LAUNCH_SEED_OPTION_IDS.filter(
    (key) => before?.agent !== after.agent || previous?.[key] !== next?.[key]
  )
}

// Record at commit time. A batch may still be syncing another bot when the next save runs.
export function recordSeatEdits(owner: BotController, before: Bot, after: Bot) {
  if (before.launchRevision === after.launchRevision) {
    return
  }
  const byBot = pending.get(owner) ?? new Map<string, Set<Key>>()
  pending.set(owner, byBot)
  const keys = byBot.get(after.id) ?? new Set<Key>()
  for (const key of changedKeys(before, after)) {
    keys.add(key)
  }
  byBot.set(after.id, keys)
}

export function pendingSeatEdits(
  owner: BotController,
  before: Setup | undefined,
  after: Setup & Pick<Bot, 'id'>
) {
  return [...(pending.get(owner)?.get(after.id) ?? changedKeys(before, after))]
}

export function clearSeatEdits(owner: BotController, botId: string) {
  pending.get(owner)?.delete(botId)
}
