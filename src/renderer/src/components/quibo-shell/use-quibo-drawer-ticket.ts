import { useMemo, useState } from 'react'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { pipelineComputers } from './quibo-pipeline-computers'
import {
  engineItemIdentity,
  taskLaunchTicket,
  type QuiboSourcedApproval,
  type QuiboSourcedTicket,
  type QuiboWorkItems
} from './quibo-work-items'
import type { QuiboCloudSessionsByComputer } from './use-quibo-cloud-sessions'
import { usePipelineRows } from './use-quibo-pipeline-rows'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketRef } from './use-quibo-ticket-drawer'

const sameTitle = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase()

/** The listed ticket behind a row. A computer may stop listing its copy while another keeps one. */
export function findDrawerTicket(
  items: QuiboWorkItems,
  ref: QuiboTicketRef,
  orgName: string
): QuiboSourcedTicket | null {
  if (ref.kind === 'engine-id') {
    return taskLaunchTicket(items, ref.id)
  }
  if (ref.kind === 'engine') {
    const identity = engineItemIdentity(ref, ref.id)
    return (
      items.tickets.find(({ key }) => key === ref.key) ??
      items.tickets.find((ticket) => engineItemIdentity(ticket, ticket.id) === identity) ??
      null
    )
  }
  // A Notion card and its engine ticket share only their title, so two such tickets cannot be acted on.
  const matches = items.tickets.filter(
    (ticket) =>
      !ticket.internal &&
      (!ticket.source || ticket.source.orgName === orgName) &&
      sameTitle(ticket.title, ref.task.title)
  )
  const match = matches[0] ? taskLaunchTicket(items, matches[0].id) : null
  return match && matches.length > 1 ? { ...match, source: null } : match
}

/** The ticket's approvals; one that may belong to another ticket cannot be decided here. */
export function drawerApprovals(
  items: QuiboWorkItems,
  ticket: QuiboSourcedTicket | null
): QuiboSourcedApproval[] {
  if (!ticket) {
    return []
  }
  const identity = engineItemIdentity(ticket, ticket.id)
  const own = items.approvals.filter(
    (approval) => engineItemIdentity(approval, approval.ticketId) === identity
  )
  return ticket.source ? own : own.map((approval) => ({ ...approval, source: null }))
}

type DrawerTicketInput = {
  ticket: QuiboTicketRef
  state: Pick<QuiboShellState, 'activeComputer' | 'snapshot' | 'fleet' | 'workItems'>
  activeOrg: QuiboOrgSummary
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  cloudSessions: QuiboCloudSessionsByComputer
}

/** Everything the app knows about the open ticket, and why when it knows nothing. */
export function useQuiboDrawerTicket({
  ticket: ref,
  state,
  activeOrg,
  ...workspaces
}: DrawerTicketInput) {
  const { activeComputer, snapshot, fleet, workItems } = state
  const found = useMemo(
    () => findDrawerTicket(workItems, ref, activeOrg.name),
    [workItems, ref, activeOrg.name]
  )
  // Its id and title still name the ticket once it is gone.
  const [last, setLast] = useState(found)
  if (found && found !== last) {
    setLast(found)
  }

  const linkedTickets = useMemo(
    () =>
      found?.groupId
        ? workItems.tickets.filter(
            ({ id, groupId, source }) =>
              id !== found.id &&
              groupId === found.groupId &&
              source?.computerId === found.source?.computerId &&
              source?.orgName === found.source?.orgName
          )
        : [],
    [workItems, found]
  )
  const only = useMemo(
    () => ({
      activeComputer,
      snapshot,
      fleet,
      workItems: { ...workItems, tickets: found ? [found, ...linkedTickets] : [] }
    }),
    [activeComputer, snapshot, fleet, workItems, found, linkedTickets]
  )
  const { rows } = usePipelineRows({ state: only, activeOrg, ...workspaces })
  const rowOf = (id: string | undefined) => rows.find(({ ticketId }) => ticketId === id) ?? null
  const computers = pipelineComputers({ activeComputer, activeOrg, snapshot, fleet })
  const computer =
    computers.find((entry) => entry.computer.id === found?.source?.computerId) ??
    (computers.length === 1 ? computers[0] : null)
  const own = found?.source ? computer?.snapshot : null
  const unread = computers.filter(
    (entry) => entry.state === 'offline' || entry.snapshot?.unread?.includes('tickets')
  )
  return {
    ticket: found,
    lastTicket: last,
    row: rowOf(found?.id),
    /** The rest of a change that spans several apps. */
    linked: linkedTickets.map((ticket) => ({ ticket, row: rowOf(ticket.id) })),
    computer,
    claim: own?.claims.find(({ ticketId }) => ticketId === found?.id) ?? null,
    /** False when the computer did not say which agents hold a ticket. */
    claimsRead: own?.unread?.includes('claims') === false,
    approvals: drawerApprovals(workItems, found),
    approvalsRead: own?.unread?.includes('approvals') === false,
    /** A person has to act and no listed approval covers it. */
    waitsAtGate: found !== null && workItems.gateTickets.some(({ key }) => key === found.key),
    /** Why no ticket was found; null when one was. */
    missing: found
      ? null
      : computers.some((entry) => entry.state === 'loading')
        ? ('loading' as const)
        : unread.length > 0
          ? ('unread' as const)
          : ('gone' as const),
    unreadComputers: unread.map(({ name }) => name)
  }
}

export type QuiboDrawerTicket = ReturnType<typeof useQuiboDrawerTicket>
