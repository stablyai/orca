import { useEffect, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { mergeHostBotListing, type HostBotListing } from '../host-bot-listing'
import { keepServerBotListing, readKeptServerBotListings } from './kept-server-bot-listings'
import { useKeptByKey } from '../../hooks/use-kept-by-key'

const EMPTY: ReadonlySet<ExecutionHostId> = new Set()

/** Starts each listed server from its kept listing, keeps each newer read, and forgets a server once the desktop stops listing it.
 *  Returns the current server ids whose disk hydration has settled for this paired host. */
export function useKeptServerBotListings(args: {
  pairedHostId: string | undefined
  confirmed: boolean
  serverHosts: readonly MobileRelayHost[]
  listings: readonly HostBotListing[]
  setListings: (update: (previous: readonly HostBotListing[]) => readonly HostBotListing[]) => void
}): ReadonlySet<ExecutionHostId> {
  const { pairedHostId, serverHosts, listings, setListings } = args
  // The ids alone: the hosts array changes on every health update.
  const ids = serverHosts.map((host) => host.hostId)
  const serverIds = useKeptByKey(ids.join('\n'), ids)
  // A server is seeded once its read has landed; one read out at a time per server.
  const reading = useRef(new Set<string>())
  // Only a listing that changed is handed on, its write waiting for the burst to settle; a kept one is already stored.
  const handed = useRef(new Map<string, HostBotListing>())
  const [hydrated, setHydrated] = useState(EMPTY)
  const [hydratedFor, setHydratedFor] = useState(pairedHostId)
  if (hydratedFor !== pairedHostId) {
    setHydratedFor(pairedHostId)
    setHydrated(EMPTY)
  }
  // A read that lands after the screen moved to another paired host, or went away, is dropped.
  const shownFor = useRef<string | undefined>(undefined)
  const hasServers = serverIds.length > 0
  useEffect(() => {
    shownFor.current = hasServers ? pairedHostId : undefined
    return () => {
      shownFor.current = undefined
    }
  }, [pairedHostId, hasServers])
  useEffect(() => {
    if (!pairedHostId) {
      return
    }
    const slot = (hostId: ExecutionHostId): string => `${pairedHostId}\n${hostId}`
    // A change to the server list mid-read never cancels it: each server's read lands once.
    const unread = serverIds.filter(
      (hostId) => !hydrated.has(hostId) && !reading.current.has(slot(hostId))
    )
    if (unread.length === 0) {
      return
    }
    unread.forEach((hostId) => reading.current.add(slot(hostId)))
    void readKeptServerBotListings(pairedHostId, unread).then((kept) => {
      unread.forEach((hostId) => {
        reading.current.delete(slot(hostId))
      })
      if (shownFor.current !== pairedHostId) {
        return
      }
      // A read that landed first is newer than anything kept.
      if (kept.length > 0) {
        kept.forEach((entry) => handed.current.set(slot(entry.hostId), entry))
        setListings((previous) => {
          const next = new Map<ExecutionHostId, HostBotListing>(kept.map((l) => [l.hostId, l]))
          for (const entry of previous) {
            next.set(entry.hostId, mergeHostBotListing(next.get(entry.hostId), entry, true))
          }
          return [...next.values()]
        })
      }
      setHydrated((previous) => new Set([...previous, ...unread]))
    })
  }, [pairedHostId, serverIds, setListings, hydrated])

  const lastServerIds = useRef<ReadonlySet<ExecutionHostId> | null>(null)
  useEffect(() => {
    lastServerIds.current = null
  }, [pairedHostId])
  useEffect(() => {
    if (!pairedHostId) {
      return
    }
    const listed = new Set<ExecutionHostId>(serverIds)
    for (const listing of listings) {
      const key = `${pairedHostId}\n${listing.hostId}`
      if (
        listing.kind === 'listed' &&
        listed.has(listing.hostId) &&
        (args.confirmed || lastServerIds.current?.has(listing.hostId) !== false) &&
        hydrated.has(listing.hostId) &&
        handed.current.get(key) !== listing
      ) {
        handed.current.set(key, listing)
        keepServerBotListing(pairedHostId, listing.hostId, listing)
      }
    }
  }, [pairedHostId, serverIds, listings, hydrated, args.confirmed])

  useEffect(() => {
    if (!pairedHostId || !args.confirmed) {
      return
    }
    const current = new Set<ExecutionHostId>(serverIds)
    for (const hostId of lastServerIds.current ?? EMPTY) {
      if (!current.has(hostId)) {
        handed.current.delete(`${pairedHostId}\n${hostId}`)
        keepServerBotListing(pairedHostId, hostId, null)
      }
    }
    lastServerIds.current = current
  }, [pairedHostId, serverIds, args.confirmed])

  return hydrated
}
