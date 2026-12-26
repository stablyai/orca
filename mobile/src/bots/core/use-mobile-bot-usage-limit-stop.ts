// A bot's soonest usage-limit stop in its workspaces, read from its host's status feed as the desktop's row reads it.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  hostUsageLimitStops,
  type HostUsageLimitStop
} from '../../../../src/shared/bots/hosts/host-usage-limit-stops'
import { readSharedNow, useSharedNowSnapshot } from '../../hooks/use-now'
import { mobileStructuredSessionStatusFeed } from '../../session/native-chat/agent-session/mobile-structured-session-status-feed'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

type TimedStop = HostUsageLimitStop & { now: number }

/** `pairedHostId`: the paired computer whose feed lists the bot's sessions; null reads nothing.
 *  The host's stops are derived once for every row; each compares one string, so a stop elsewhere
 *  re-renders nothing. */
export function useMobileBotUsageLimitStop(
  pairedHostId: string | null,
  workspaceIds: readonly string[],
  intervalMs: number
): TimedStop | null {
  const clients = useRpcClientContext()
  const subscribe = useCallback(
    (notify: () => void) =>
      pairedHostId ? clients.subscribeHostState(pairedHostId, notify) : subscribeToNothing(),
    [clients, pairedHostId]
  )
  const readClient = useCallback(
    () => (pairedHostId ? clients.getExistingClient(pairedHostId) : null),
    [clients, pairedHostId]
  )
  const client = useSyncExternalStore(subscribe, readClient, readClient)
  const stops = useMemo(
    () => (client ? hostUsageLimitStops(mobileStructuredSessionStatusFeed(client)) : null),
    [client]
  )
  const wanted = useMemo(() => new Set(workspaceIds), [workspaceIds])
  const stopAt = useCallback(
    (now: number) => stops?.stopsAt(now).find((stop) => wanted.has(stop.workspaceId)),
    [stops, wanted]
  )
  const readStop = useCallback(() => {
    const stop = stopAt(readSharedNow(intervalMs))
    return stop ? JSON.stringify(stop) : ''
  }, [stopAt, intervalMs])
  const key = useSyncExternalStore(stops?.subscribe ?? subscribeToNothing, readStop, readStop)
  const stop = useMemo<HostUsageLimitStop | null>(() => (key ? JSON.parse(key) : null), [key])
  // A clock change can expire a stop or restore one after a backwards time adjustment.
  const now = useSharedNowSnapshot(
    intervalMs,
    (time) => (stopAt(time) ? time : null),
    stops !== null
  )
  return stop && now !== null ? { ...stop, now } : null
}
