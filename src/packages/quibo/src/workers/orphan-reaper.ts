import type { HostAdapter, HostAgent, HostAgentStatus } from '../bridge/host-contract'
import type { CompactTarget } from './session-context'
import type { CloseResult } from './idle-workers'
import { parseWorkerName } from './worker-list'

export const STALE_AFTER_CLOSE_MS = 24 * 60 * 60_000

export type TicketState = { id: string; phase: string | null; updated_at: string | null }
export type StaleTarget = CompactTarget & { ticketId: string; closedAt: number }
export type StaleSession = { target: StaleTarget; status: HostAgentStatus; cwd: string | null }
export type ReaperRules = {
  isClosed: (phase: string | null) => boolean
  now?: () => number
}

/** The ticket a session is named after; null for the architect and anything not named by Quibo. */
function sessionTicket(agent: HostAgent): string | null {
  return (agent.name && parseWorkerName(agent.name)?.ticketId) || null
}

export function sessionTicketIds(agents: readonly HostAgent[]): string[] {
  return [...new Set(agents.map(sessionTicket).filter((id) => id !== null))].sort()
}

export function findStaleSessions(
  agents: readonly HostAgent[],
  tickets: readonly TicketState[],
  { isClosed, now = Date.now }: ReaperRules
): StaleSession[] {
  return agents.flatMap((agent) => {
    const ticketId = sessionTicket(agent)
    // Working, blocked and unknown all count as running.
    if (!ticketId || (agent.status !== 'idle' && agent.status !== 'done')) {
      return []
    }
    const known = tickets.filter((ticket) => ticket.id.toUpperCase() === ticketId)
    // updated_at is the closest thing to a close time; a later edit only delays the suggestion.
    const closedAt = Math.max(...known.map((ticket) => Date.parse(ticket.updated_at ?? '')))
    const closed = known.length > 0 && known.every((ticket) => isClosed(ticket.phase))
    if (!closed || !(now() - closedAt > STALE_AFTER_CLOSE_MS)) {
      return []
    }
    const session = agent.session?.value ?? null
    const target = { paneId: agent.paneId, name: agent.name!, session, ticketId, closedAt }
    return [{ target, status: agent.status, cwd: agent.cwd }]
  })
}

/** Closes the confirmed targets that are still stale, each re-read right before its close. */
export async function closeStale(
  host: Pick<HostAdapter, 'agents' | 'close'>,
  targets: readonly StaleTarget[],
  options: ReaperRules & { tickets: (ids: string[]) => Promise<readonly TicketState[]> }
): Promise<CloseResult> {
  const result: CloseResult = { closed: [], skipped: [] }
  for (const target of targets) {
    const skip = (reason: string) => result.skipped.push({ name: target.name, reason })
    try {
      const tickets = await options.tickets([target.ticketId])
      const still = findStaleSessions(await host.agents(), tickets, options).some(
        ({ target: live }) =>
          live.paneId === target.paneId &&
          live.name === target.name &&
          live.session === target.session &&
          live.closedAt === target.closedAt
      )
      if (!still) {
        skip('No longer stale')
        continue
      }
      await host.close(target.paneId)
      result.closed.push(target.name)
    } catch (error) {
      skip(error instanceof Error ? error.message : 'Cannot close the pane')
    }
  }
  return result
}
