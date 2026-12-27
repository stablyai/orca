import { newBotName } from '../../../shared/bot-types'

/** Number suggested names and refuse collisions for explicit ones. */
export function freeBotName(
  bots: readonly { id: string; name: string }[],
  requested: string,
  avatar: string | null
): string {
  const name = newBotName(requested, bots, avatar)
  assertBotNameFree(bots, name, null)
  return name
}

/** Refuses `name` when a bot other than `exceptBotId` holds it, in any case. */
export function assertBotNameFree(
  bots: readonly { id: string; name: string }[],
  name: string,
  exceptBotId: string | null
): void {
  const key = name.trim().toLowerCase()
  if (bots.some((bot) => bot.id !== exceptBotId && bot.name.toLowerCase() === key)) {
    throw new Error('bot_name_taken')
  }
}
