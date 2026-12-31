import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { AnnouncementEntry } from './announcement'
import { ANNOUNCEMENTS } from './announcements'
import {
  markAnnouncementsSeen,
  newestUnseen,
  readSeenAnnouncements,
  type SeenAnnouncements
} from './seen-announcements'

// Home has drawn its lists by then, and a second computer has had time to connect and have its say.
const SETTLE_MS = 900

// One chance per launch, whichever way it goes.
let launchSpent = ANNOUNCEMENTS.length === 0

/** The person is using Home, so this launch has no quiet moment left. */
export function noteHomeTouched(): void {
  launchSpent = true
}

type Computer = { readonly hostId: string; readonly client: RpcClient | null }

/**
 * The announcement to open over Home, once per launch and only on a calm one: not when a chat, a
 * notification or a pairing link took the person elsewhere, and not once they have touched Home.
 */
export function useLaunchAnnouncement(home: {
  focused: boolean
  computers: readonly Computer[]
  states: Readonly<Record<string, ConnectionState>>
}): {
  entry: AnnouncementEntry | null
  onClose: () => void
} {
  const { focused, computers, states } = home
  const [entry, setEntry] = useState<AnnouncementEntry | null>(null)
  const reachable = computers.flatMap(({ hostId, client }) =>
    client !== null && states[hostId] === 'connected' ? [client] : []
  )
  const connected = useRef(reachable)
  useEffect(() => {
    connected.current = reachable
  })
  const connectedCount = reachable.length

  useEffect(() => {
    if (launchSpent) {
      return
    }
    if (!focused) {
      // Home mounted under another screen, or something opened over it first.
      launchSpent = true
      return
    }
    if (connectedCount === 0) {
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      void askComputers(connected.current).then((answered) => {
        // None that keeps this has connected yet; the next one to connect is asked.
        if (stale || answered.length === 0 || launchSpent) {
          return
        }
        launchSpent = true
        const next = newestUnseen(
          ANNOUNCEMENTS,
          answered.map(({ seen }) => seen)
        )
        const shows = next !== null && AppState.currentState === 'active'
        if (shows) {
          setEntry(next)
        }
        settleSeen(answered, shows)
      })
    }, SETTLE_MS)
    return () => {
      // An answer that lands once Home is gone must not settle what nobody saw.
      stale = true
      clearTimeout(timer)
    }
  }, [focused, connectedCount])

  const onClose = useCallback(() => setEntry(null), [])
  return { entry, onClose }
}

type Answered = { client: RpcClient; seen: SeenAnnouncements }

async function askComputers(clients: readonly RpcClient[]): Promise<Answered[]> {
  const replies = await Promise.all(
    clients.map(async (client) => ({ client, seen: await readSeenAnnouncements(client) }))
  )
  return replies.flatMap(({ client, seen }) => (seen ? [{ client, seen }] : []))
}

/** Leaves the computers agreeing, so none brings back what another has seen shown. */
function settleSeen(answered: readonly Answered[], shown: boolean): void {
  const ids = ANNOUNCEMENTS.map(({ id }) => id).filter(
    // Showing one settles the older ones too: they wait in What's new.
    (id) => shown || answered.some(({ seen }) => seen.seen.includes(id))
  )
  for (const { client, seen } of answered) {
    const missing = ids.filter((id) => !seen.seen.includes(id))
    if (missing.length > 0) {
      void markAnnouncementsSeen(client, missing)
    }
  }
}
