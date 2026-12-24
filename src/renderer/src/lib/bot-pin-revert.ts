import type { Bot } from '../../../shared/bot-types'

/** After a failed pin save, the list with the bot's pin as it was; null when a refresh already
 *  replaced the pin shown, or nothing would change, so nothing newer is undone. */
export function withFailedPinReverted<B extends Pick<Bot, 'id' | 'pinnedAt'>>(
  bots: readonly B[],
  botId: string,
  attempted: number | null,
  previous: number | undefined
): B[] | null {
  const shown = bots.find((bot) => bot.id === botId)
  if (!shown || shown.pinnedAt !== (attempted ?? undefined) || shown.pinnedAt === previous) {
    return null
  }
  return bots.map((bot) => {
    if (bot.id !== botId) {
      return bot
    }
    const next = { ...bot, pinnedAt: previous }
    if (previous === undefined) {
      delete next.pinnedAt
    }
    return next
  })
}

/** One pin or unpin save, as `begin` hands it out. */
export type PinSaveTicket = { key: string; seq: number }

/** Each bot's pin saves still out, so a failed one puts back the last pin its host confirmed, never
 *  a pin another save only showed, and only when no newer pin change owns the row. */
function createPinSaves() {
  const byBot = new Map<
    string,
    { latest: number; inFlight: number; confirmed: number | undefined }
  >()
  const settle = (ticket: PinSaveTicket) => {
    const saves = byBot.get(ticket.key)!
    saves.inFlight -= 1
    if (saves.inFlight === 0) {
      byBot.delete(ticket.key)
    }
    return saves
  }
  return {
    /** `shown`: the pin shown as the change starts, which the host holds when no other save is out. */
    begin(key: string, shown: number | undefined): PinSaveTicket {
      const saves = byBot.get(key) ?? { latest: 0, inFlight: 0, confirmed: shown }
      saves.latest += 1
      saves.inFlight += 1
      byBot.set(key, saves)
      return { key, seq: saves.latest }
    },
    saved(ticket: PinSaveTicket, pinnedAt: number | undefined): void {
      settle(ticket).confirmed = pinnedAt
    },
    /** The pin to put back after this save failed; null when a newer change owns the row. */
    failed(ticket: PinSaveTicket): { previous: number | undefined } | null {
      const saves = settle(ticket)
      return ticket.seq === saves.latest ? { previous: saves.confirmed } : null
    }
  }
}

export const pinSaves = createPinSaves()
