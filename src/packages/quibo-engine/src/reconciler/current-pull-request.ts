import type { PullRequest, TicketEvent } from '../contracts'

export const TRACKED = 'pull-request.tracked'

/** An open pull request outranks a merged one, which outranks a closed one; then the newest. */
export function currentPullRequest(found: PullRequest[]): PullRequest | undefined {
  const newest = [...found].sort((a, b) => b.number - a.number)
  return (
    newest.find((entry) => entry.state === 'open') ??
    newest.find((entry) => entry.state === 'merged') ??
    newest[0]
  )
}

export function trackedPullRequest(history: TicketEvent[]): number | null {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].type === TRACKED) {
      const number = history[index].data.number
      return typeof number === 'number' ? number : null
    }
  }
  return null
}

/** The pull request that replaced this closed one, or null when it was the ticket's last. */
export function replacementOf(
  closed: PullRequest,
  found: PullRequest[],
  tracked: number | null
): number | null {
  const alive = (number: number) =>
    found.find((entry) => entry.number === number)?.state !== 'closed'
  const newer = currentPullRequest(found.filter((entry) => entry.number > closed.number))
  if (newer && newer.state !== 'closed') {
    return newer.number
  }
  const named = closed.supersededBy
  if (named && named !== closed.number && alive(named)) {
    return named
  }
  // GitHub's search can miss one this ticket was already seen on.
  return tracked !== null && tracked > closed.number && alive(tracked) ? tracked : null
}

/**
 * Whether a run started, or a person reopened the ticket for one, after the pull request was
 * closed. That answers the close; only a later one needs Omar.
 */
export function relaunchedSince(entry: PullRequest, history: TicketEvent[]): boolean {
  const { closedAt } = entry
  if (!closedAt) {
    return false
  }
  return history.some(
    (event) =>
      (event.type === 'claim.claimed' || isPersonReopen(event)) &&
      Date.parse(event.createdAt) > Date.parse(closedAt)
  )
}

function isPersonReopen({ type, author, data }: TicketEvent): boolean {
  const { changes } = data
  return (
    type === 'ticket.updated' &&
    author.kind === 'person' &&
    typeof changes === 'object' &&
    changes !== null &&
    'status' in changes &&
    changes.status === 'open'
  )
}
