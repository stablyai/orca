import type { Ticket } from '../contracts'

/** A finished ticket keeps its hold, for when it is reopened, but waits for nothing. */
export const waitsForLaunch = ({
  awaitingLaunch,
  status
}: Pick<Ticket, 'awaitingLaunch' | 'status'>): boolean =>
  awaitingLaunch === true && (status === 'open' || status === 'waiting')
