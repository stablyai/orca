import type { RunRequest } from '../../contracts'

/** The first round keeps the id it had before rounds, so a restarted engine still finds it. */
export const sessionId = (
  runner: 'orca' | 'herdr',
  { ticket, claimNumber, step, round = 1 }: RunRequest
): string =>
  `${runner}-${ticket.id}-${claimNumber}-${step.name}${round > 1 ? `-round-${round}` : ''}`

export const sessionRun = ({ claimNumber, step, round = 1 }: RunRequest) => ({
  claimNumber,
  step: step.name,
  ...(round > 1 ? { round } : {})
})
