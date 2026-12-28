// Ephemeral edit leases block automatic delivery; reads revalidate against deadlines and current cards.

export const QUEUED_MESSAGE_EDIT_LEASE_MS = 120_000

export type EditLeaseKey = { callerKey: string; editId: string }
