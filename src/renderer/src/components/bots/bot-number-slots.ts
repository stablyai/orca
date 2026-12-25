import { botRefKey, type BotRef } from '@/lib/bot-hosts'

export const BOT_SLOT_COUNT = 7
// v1 had no profile owner. Leave it untouched rather than claiming another profile's assignments.
function botSlotsKey(profileId: string): string {
  return `orca:bot-number-slots:v2:${profileId}`
}
const CHAT_SLOT_COUNT = 5

function readIds(key: string, count?: number): (string | null)[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(ids)) {
      return Array.from({ length: count ?? ids.length }, (_, index) =>
        typeof ids[index] === 'string' ? ids[index] : null
      )
    }
  } catch {
    // A blocked or corrupt profile keeps the normal shortcuts.
  }
  return Array.from({ length: count ?? 0 }, () => null)
}

export function readBotSlots(profileId: string): (string | null)[] {
  return readIds(botSlotsKey(profileId), BOT_SLOT_COUNT)
}

export function assignBotSlot(profileId: string, bot: BotRef, index: number | null): void {
  const key = botRefKey(bot)
  const slots = readBotSlots(profileId).map((id) => (id === key ? null : id))
  if (index !== null) {
    slots[index] = key
  }
  localStorage.setItem(botSlotsKey(profileId), JSON.stringify(slots))
}

// Keep holes when a tab closes. Only a newly seen chat may take a vacant number.
export function reconcileChatSlots(
  previous: readonly (string | null)[],
  open: readonly string[]
): (string | null)[] {
  const seen = new Set(previous)
  const remaining = new Set(open)
  const slots = Array.from({ length: CHAT_SLOT_COUNT }, (_, index) => {
    const id = previous[index]
    return id && remaining.delete(id) ? id : null
  })
  for (const id of remaining) {
    if (seen.has(id)) {
      continue
    }
    const vacancy = slots.indexOf(null)
    if (vacancy === -1) {
      break
    }
    slots[vacancy] = id
  }
  // Remember overflow without promoting it when an earlier chat closes.
  return [...slots, ...open.filter((id) => !slots.includes(id))]
}

export function chatSlots(
  profileId: string,
  bot: BotRef,
  open: readonly string[]
): (string | null)[] {
  const key = `orca:bot-chat-slots:v2:${JSON.stringify([profileId, botRefKey(bot)])}`
  const previous = readIds(key)
  const next = reconcileChatSlots(previous, open)
  if (next.some((id, i) => id !== previous[i]) || next.length !== previous.length) {
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // Do not navigate using a number we could not remember.
      return []
    }
  }
  return next.slice(0, CHAT_SLOT_COUNT)
}
