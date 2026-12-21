import {
  engineTicketSlug,
  parseEngineWorkspace
} from '../../../../packages/quibo/src/workers/worker-list'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'

/** The Engine ticket slug of a workspace, from its folder (`quibo-ticket-…`) or branch (`quibo/ticket-…`). */
export function sessionTicketSlug(workspace: { path: string; branch: string }): string | null {
  const folder =
    workspace.path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .at(-1) ?? ''
  const branch = workspace.branch.replace(/^refs\/heads\//, '').replace(/\//g, '-')
  return parseEngineWorkspace(folder)?.slug ?? parseEngineWorkspace(branch)?.slug ?? null
}

/** The ticket a session works on: its Engine slug first, then a card id (Q-383) in its label. Never a guess. */
export function ticketForSession(
  session: { ticketSlug: string | null; label: string } | null,
  tickets: readonly QuiboEngineTicket[]
): QuiboEngineTicket | null {
  if (!session) {
    return null
  }
  if (session.ticketSlug) {
    const bySlug = tickets.find((t) => engineTicketSlug(t) === session.ticketSlug)
    if (bySlug) {
      return bySlug
    }
  }
  const label = session.label.toLowerCase()
  return (
    tickets.find((t) => {
      const cardId = t.cardId.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return cardId.length > 0 && new RegExp(`(^|[^a-z0-9])${cardId}($|[^0-9])`).test(label)
    }) ?? null
  )
}
