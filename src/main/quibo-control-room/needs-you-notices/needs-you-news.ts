import type { RawEngineApproval, RawEngineTicket } from '../engine-records'

export type NeedsYouItem = { ticketId: string; label: string; detail: string | null }

const NEEDS_PERSON = new Set(['needs-approval', 'needs-owner'])

/** One item per ticket that waits for a person here; what another tool holds is not ours to ask for. */
export function needsYouItems(
  tickets: readonly RawEngineTicket[],
  approvals: readonly RawEngineApproval[]
): NeedsYouItem[] {
  const pending = new Map(
    approvals.filter(({ decision }) => decision === 'pending').map((a) => [a.ticketId, a])
  )
  return tickets
    .filter(({ id, status, heldBy }) => !heldBy && (NEEDS_PERSON.has(status) || pending.has(id)))
    .map(({ id, number, title, reason }) => ({
      ticketId: id,
      label: `T-${number} · ${title}`,
      detail: pending.get(id)?.summary || reason || null
    }))
}

/** What was not waiting at the last look. The first look finds nothing new: the bell shows those. */
export function newNeedsYou(
  seen: ReadonlySet<string> | null,
  items: readonly NeedsYouItem[]
): NeedsYouItem[] {
  return seen ? items.filter(({ ticketId }) => !seen.has(ticketId)) : []
}
