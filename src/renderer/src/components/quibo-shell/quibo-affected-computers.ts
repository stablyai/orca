export type QuiboActedItem = {
  computerId: string
  ticketId: string
  approvalId?: string
}

type ItemSnapshot = {
  tickets: readonly { id: string }[]
  approvals: readonly { id: string; ticketId: string }[]
}

type ItemHolder = {
  computer: { id: string }
  snapshot: ItemSnapshot | null
  otherOrgSnapshots: readonly ItemSnapshot[]
}

/** The computer that ran the action, plus every other one whose snapshot shows the same item. */
export function computersToRefresh(
  { computerId, ticketId, approvalId }: QuiboActedItem,
  fleet: readonly ItemHolder[]
): string[] {
  const showsItem = ({ tickets, approvals }: ItemSnapshot): boolean =>
    tickets.some((ticket) => ticket.id === ticketId) ||
    approvals.some((approval) => approval.id === approvalId || approval.ticketId === ticketId)
  const holders = fleet.filter(
    ({ snapshot, otherOrgSnapshots }) =>
      (snapshot && showsItem(snapshot)) || otherOrgSnapshots.some(showsItem)
  )
  return [...new Set([computerId, ...holders.map(({ computer }) => computer.id)])]
}
