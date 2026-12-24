import type { Ticket } from '../contracts'

/** A finished ticket keeps its hold, for when it is reopened, but waits for nothing. */
export const waitsForLaunch = ({
  awaitingLaunch,
  status,
  heldBy
}: Pick<Ticket, 'awaitingLaunch' | 'status' | 'heldBy'>): boolean =>
  awaitingLaunch === true && !heldBy && (status === 'open' || status === 'waiting')
