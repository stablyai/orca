import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'

/** The engine starts it only after someone presses Launch. */
export const waitsForLaunch = ({
  awaitingLaunch,
  status
}: Pick<QuiboEngineTicket, 'awaitingLaunch' | 'status'>): boolean =>
  awaitingLaunch === true && (status === 'open' || status === 'waiting')
