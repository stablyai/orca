import { EngineError, type MirroredTicket, type MirrorOutcome } from '../contracts'
import { z } from 'zod'
import type { NotionCard } from './notion-cards'

const day = z.iso.date()

export function parseDay(value: string): string {
  if (!day.safeParse(value).success) {
    throw new EngineError('invalid', '--finished-since needs a real date as YYYY-MM-DD')
  }
  return value
}

/** A plain day compares as a day; a moment counts from midnight on this computer. */
const isSince = (finishedAt: string, since: string): boolean =>
  day.safeParse(finishedAt).success
    ? finishedAt >= since
    : Date.parse(finishedAt) >= new Date(`${since}T00:00:00`).getTime()

export type Chosen = {
  tickets: MirroredTicket[]
  /** Finished before the day, or finished without a card that says when. */
  skipped: { old: number; undated: number }
  /** Finished ones judged by their last edit, because the card has no completed date. */
  byLastEdit: number
}

/** Leaves out finished tickets from before a day, unless the engine already has them. */
export async function withoutOldFinished(
  tickets: MirroredTicket[],
  cards: readonly NotionCard[],
  since: string,
  /** Asks the engine, so "already has it" means the same here as when it writes. */
  dryRun: (tickets: MirroredTicket[]) => Promise<MirrorOutcome[]>
): Promise<Chosen> {
  const byId = new Map(cards.map((card) => [card.id, card]))
  const cardOf = ({ id }: MirroredTicket): NotionCard | undefined =>
    id === null ? undefined : byId.get(id)
  const dateOf = (ticket: MirroredTicket): string | null => cardOf(ticket)?.finishedAt ?? null
  const candidates = tickets.filter((ticket) => {
    const date = dateOf(ticket)
    return ticket.heldBy === 'finished' && !(date && isSince(date, since))
  })
  const outcomes = candidates.length > 0 ? await dryRun(candidates) : []
  const left = candidates.filter((_, index) => outcomes[index].action === 'created')
  const out = new Set(left)
  const undated = left.filter((ticket) => dateOf(ticket) === null).length
  return {
    tickets: tickets.filter((ticket) => !out.has(ticket)),
    skipped: { old: left.length - undated, undated },
    byLastEdit: tickets.filter(
      (ticket) => ticket.heldBy === 'finished' && cardOf(ticket)?.hasCompletedDate === false
    ).length
  }
}
