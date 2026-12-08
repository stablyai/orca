import type { Bot } from '../../../shared/bot-types'

/** After a failed pin save, the list with the bot's pin as it was; null when a refresh already
 *  replaced the pin shown, so nothing newer is undone. */
export function withFailedPinReverted<B extends Pick<Bot, 'id' | 'pinnedAt'>>(
  bots: readonly B[],
  botId: string,
  attempted: number | null,
  previous: number | undefined
): B[] | null {
  const shown = bots.find((bot) => bot.id === botId)
  if (!shown || shown.pinnedAt !== (attempted ?? undefined)) {
    return null
  }
  return bots.map((bot) => {
    if (bot.id !== botId) {
      return bot
    }
    const { pinnedAt: _attempted, ...rest } = bot
    return (previous === undefined ? rest : { ...rest, pinnedAt: previous }) as B
  })
}
