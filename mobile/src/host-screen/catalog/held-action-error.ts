import type { Query } from '@tanstack/react-query'
import type { RefObject } from 'react'

export type FetchWorktreesOptions = {
  allowDuringModal?: boolean
  serverRows?: boolean
  /** The refresh's confirmed reads leave the action error, as a failed removal's own refresh must. */
  keepActionError?: boolean
}

/** Holds the action error through the catalog reads a refresh waits on: one in flight, then its own. */
export function holdActionError(
  heldReads: RefObject<number>,
  query: Query,
  options: FetchWorktreesOptions
): void {
  if (options.keepActionError) {
    heldReads.current = query.state.fetchStatus === 'fetching' ? 2 : 1
  }
}

/** A confirmed read clears the action error unless a refresh holds it; it spends one held read. */
export function clearsActionError(heldReads: RefObject<number>): boolean {
  if (heldReads.current > 0) {
    heldReads.current -= 1
    return false
  }
  return true
}
