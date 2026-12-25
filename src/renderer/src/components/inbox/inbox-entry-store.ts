// This computer's owner inbox with its entries, read once for every reader of the open panel.
import { useSyncExternalStore } from 'react'
import type {
  OwnerInboxEntry,
  OwnerInboxList
} from '../../../../shared/owner-inbox/owner-inbox-entry'
import { createOwnerInboxRead } from './owner-inbox-read'

/** What waits in every workspace's inbox. */
export type InboxEntries = {
  /** False until the first read answers. */
  loaded: boolean
  /** The first reads failed, so nothing is known about what waits. */
  failed: boolean
  entries: readonly OwnerInboxEntry[]
}

const EMPTY: InboxEntries = { loaded: false, failed: false, entries: [] }

const listeners = new Set<() => void>()
let inbox: InboxEntries = EMPTY

const read = createOwnerInboxRead<OwnerInboxList>({
  method: 'inbox.owner.list',
  params: () => ({}),
  onChange: publish
})

function publish(): void {
  inbox =
    listeners.size > 0
      ? {
          loaded: read.loaded(),
          failed: read.failed() && !read.loaded(),
          entries: read.value()?.feed ?? []
        }
      : EMPTY
  listeners.forEach((listener) => listener())
}

function subscribeInboxEntries(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    read.start()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      // A later reader starts unloaded rather than from an old read.
      read.stop()
      inbox = EMPTY
    }
  }
}

const readInboxEntries = (): InboxEntries => inbox

/** Takes an entry the owner just dealt with out of the feed, ahead of the next read. */
export function settleInboxEntry(entry: OwnerInboxEntry): void {
  read.amend((held) => ({ ...held, feed: held.feed.filter((kept) => kept.id !== entry.id) }))
  publish()
}

/** Reads the inbox again after a failed read. */
export const retryInboxEntries = (): void => read.retry()

/** The inbox, read while any reader holds it. */
export function useInboxEntries(): InboxEntries {
  return useSyncExternalStore(subscribeInboxEntries, readInboxEntries, readInboxEntries)
}
