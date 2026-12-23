import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import { engineTicketSlug } from '../../../../packages/quibo/src/workers/worker-list'
import { sessionTicketSlug } from './quibo-session-ticket'
import type { QuiboSourcedTicket } from './quibo-work-items'

export type QuiboLinkedPullRequest = Pick<GitHubWorkItem, 'url' | 'title' | 'branchName'>

const LEADING_CARD = /^\W*([a-z][a-z0-9]*-\d+)\b/i
const BRANCH_CARD = /(?:^|\/)([a-z][a-z0-9]*-\d+)(?=$|[-_/])/i

const sameUrl = (left: string | null | undefined, right: string): boolean =>
  left?.replace(/\/+$/, '').toLowerCase() === right.replace(/\/+$/, '').toLowerCase()

function cardIds({ cardId, title }: QuiboSourcedTicket): string[] {
  // The source card leads the title of a ticket that came from one (`Q-447: …`).
  return [cardId, LEADING_CARD.exec(title)?.[1]].flatMap((id) => (id ? [id.toUpperCase()] : []))
}

/** The ticket a pull request belongs to. Null when none is known or more than one fits: never a guess. */
export function ticketForPullRequest(
  { url, title, branchName }: QuiboLinkedPullRequest,
  tickets: readonly QuiboSourcedTicket[]
): QuiboSourcedTicket | null {
  const slug = branchName ? sessionTicketSlug({ path: '', branch: branchName }) : null
  const named = (LEADING_CARD.exec(title) ?? BRANCH_CARD.exec(branchName ?? ''))?.[1].toUpperCase()
  const rules: ((ticket: QuiboSourcedTicket) => boolean)[] = [
    (ticket) => sameUrl(ticket.facts?.prUrl, url),
    (ticket) => slug !== null && engineTicketSlug(ticket) === slug,
    (ticket) => named !== undefined && cardIds(ticket).includes(named)
  ]
  for (const fits of rules) {
    const found = tickets.filter(fits)
    if (found.length > 0) {
      return found.length === 1 ? found[0] : null
    }
  }
  return null
}
