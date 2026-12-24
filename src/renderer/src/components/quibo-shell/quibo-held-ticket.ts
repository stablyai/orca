import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'

/** The engine starts it only after someone presses Launch. */
export const waitsForLaunch = ({
  awaitingLaunch,
  heldBy,
  status
}: Pick<QuiboEngineTicket, 'awaitingLaunch' | 'heldBy' | 'status'>): boolean =>
  !heldBy && awaitingLaunch === true && (status === 'open' || status === 'waiting')

/** Why a launched ticket has not started, in the engine's words. */
export const waitReason = (
  ticket: Pick<QuiboEngineTicket, 'awaitingLaunch' | 'heldBy' | 'status' | 'reason'>
): string | null =>
  ticket.status === 'waiting' && !waitsForLaunch(ticket) ? ticket.reason || null : null
