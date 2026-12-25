// What waits in this computer's owner inbox, counted by source, for the Inbox tab's badge: the host publishes
// the counts, so no entry with its body is read while the panel is closed.
import { useSyncExternalStore } from 'react'
import type { OwnerInboxOpenCounts } from '../../../../shared/owner-inbox/owner-inbox-open-counts'
import { createOwnerInboxRead } from './owner-inbox-read'

const EMPTY: OwnerInboxOpenCounts = { groups: [] }
const listeners = new Set<() => void>()
let counts: OwnerInboxOpenCounts = EMPTY

const read = createOwnerInboxRead<OwnerInboxOpenCounts>({
  method: 'inbox.owner.counts',
  params: () => ({}),
  onChange: publish
})

function publish(): void {
  counts = listeners.size > 0 ? (read.value() ?? EMPTY) : EMPTY
  listeners.forEach((listener) => listener())
}

function subscribeInboxOpenCounts(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    read.start()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      read.stop()
      counts = EMPTY
    }
  }
}

const readInboxOpenCounts = (): OwnerInboxOpenCounts => counts

/** The open entries by source, read while any reader holds them. */
export function useInboxOpenCounts(): OwnerInboxOpenCounts {
  return useSyncExternalStore(subscribeInboxOpenCounts, readInboxOpenCounts, readInboxOpenCounts)
}
