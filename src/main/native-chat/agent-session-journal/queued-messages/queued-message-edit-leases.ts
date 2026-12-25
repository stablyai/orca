// Ephemeral edit leases block automatic delivery; reads revalidate against deadlines and current cards.

import type { QueuedMessageRow } from './queued-message-table'

export const QUEUED_MESSAGE_EDIT_LEASE_MS = 120_000

export type EditLeaseKey = { callerKey: string; editId: string }

export type QueuedMessageEditLease = Pick<
  QueuedMessageRow,
  'messageId' | 'fingerprint' | 'state' | 'consumedAs'
>
