import { createHash } from 'node:crypto'
import type { RawEngineApproval, RawEngineTicket } from './engine-records'

/** Changes whenever the items behind an org's Needs you badge may have, even at the same count. */
export function needsYouMarker(
  tickets: readonly Pick<RawEngineTicket, 'id' | 'status' | 'updatedAt'>[],
  approvals: readonly Pick<RawEngineApproval, 'id' | 'ticketId' | 'decision'>[]
): string {
  const rows = [
    ...tickets.map((t) => JSON.stringify(['ticket', t.id, t.status, t.updatedAt])),
    ...approvals
      .filter((a) => a.decision === 'pending')
      .map((a) => JSON.stringify(['approval', a.id, a.ticketId]))
  ].sort()
  return createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 32)
}
