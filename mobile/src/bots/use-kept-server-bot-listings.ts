import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostBotListing } from './host-bot-listing'
import { keepServerBotListing, readKeptServerBotListings } from './kept-server-bot-listings'
import { useKeptByKey } from '../hooks/use-kept-by-key'

const NO_SLOTS: ReadonlySet<string> = new Set()

/** Starts each listed server from its kept listing, keeps each newer read, and forgets a server once the desktop stops listing it.
 *  Returns the current server ids whose disk hydration has settled for this paired host. */
export function useKeptServerBotListings(args: {
  pairedHostId: string | undefined
  serverHosts: readonly MobileRelayHost[]
  listings: readonly HostBotListing[]
  setListings: (update: (previous: readonly HostBotListing[]) => readonly HostBotListing[]) => void
}): ReadonlySet<ExecutionHostId> {
  const { pairedHostId, serverHosts, listings, setListings } = args
  // The ids alone: the hosts array changes on every health update.
  const ids = serverHosts.map((host) => host.hostId)
  const serverIds = useKeptByKey(ids.join('\n'), ids)
  // A server is seeded once its read has landed; one read out at a time per server.
  const seeded = useRef(new Set<string>())
  const reading = useRef(new Set<string>())
  // Only a listing that changed is handed on, its write waiting for the burst to settle; a kept one is already stored.
  const handed = useRef(new Map<string, HostBotListing>())
  const [hydratedSlots, setHydratedSlots] = useState<ReadonlySet<string>>(NO_SLOTS)
  const [hydratedFor, setHydratedFor] = useState(pairedHostId)
  if (hydratedFor !== pairedHostId) {
    setHydratedFor(pairedHostId)
    setHydratedSlots(NO_SLOTS)
  }
  // A read that lands after the screen moved to another paired host, or went away, is dropped.
  const shownFor = useRef<string | undefined>(undefined)
  useEffect(() => {
    shownFor.current = pairedHostId
    return () => {
      shownFor.current = undefined
      seeded.current.clear()
    }
  }, [pairedHostId])
  useEffect(() => {
    if (!pairedHostId) {
      return
    }
    const slot = (hostId: ExecutionHostId): string => `${pairedHostId}\n${hostId}`
    // A change to the server list mid-read never cancels it: each server's read lands once.
    const unread = serverIds.filter(
      (hostId) => !seeded.current.has(slot(hostId)) && !reading.current.has(slot(hostId))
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
      unread.forEach((hostId) => {
        seeded.current.add(slot(hostId))
      })
      // A read that landed first is newer than anything kept.
      if (kept.length > 0) {
        kept.forEach((entry) => handed.current.set(slot(entry.hostId), entry))
        setListings((previous) => [
          ...previous,
          ...kept.filter((entry) => !previous.some((listing) => listing.hostId === entry.hostId))
        ])
      }
      // One completion tick even on an empty disk response so down notices can settle.
      setHydratedSlots((previous) => {
        const next = new Set(previous)
        unread.forEach((hostId) => next.add(slot(hostId)))
        return next
      })
    })
  }, [pairedHostId, serverIds, setListings])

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
        handed.current.get(key) !== listing
      ) {
        handed.current.set(key, listing)
        keepServerBotListing(pairedHostId, listing.hostId, listing)
      }
    }
  }, [pairedHostId, serverIds, listings])

  // A server the desktop no longer lists is unpaired: its kept listing goes. An empty list says nothing.
  const lastServerIds = useRef<readonly MobileRelayHost['hostId'][]>([])
  useEffect(() => {
    if (!pairedHostId || serverIds.length === 0) {
      return
    }
    for (const hostId of lastServerIds.current) {
      if (!serverIds.includes(hostId)) {
        handed.current.delete(`${pairedHostId}\n${hostId}`)
        keepServerBotListing(pairedHostId, hostId, null)
      }
    }
    lastServerIds.current = serverIds
  }, [pairedHostId, serverIds])

  return useMemo(
    () =>
      new Set(
        pairedHostId
          ? serverIds.filter((hostId) => hydratedSlots.has(`${pairedHostId}\n${hostId}`))
          : []
      ),
    [pairedHostId, serverIds, hydratedSlots]
  )
}
