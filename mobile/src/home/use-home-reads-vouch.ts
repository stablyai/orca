import { useCallback, useState } from 'react'
import { CALM_STATUS_REVEAL_DELAY_MS } from '#shared/remote-runtime/connection-status/calm-status-reveal'
import type { ConnectionState } from '../transport/connection/connection-state'
import { useEachExpires } from './use-each-expires'

type Vouched = Readonly<{
  hostStates: Readonly<Record<string, ConnectionState>>
  lastConnected: Readonly<Record<string, number | null>>
  /** By connected computer: when its oldest connect whose reads still count was made. */
  since: Readonly<Record<string, number>>
}>

function follow(
  { since }: Pick<Vouched, 'since'>,
  { hostStates, lastConnected }: Omit<Vouched, 'since'>
): Vouched {
  const next: Record<string, number> = {}
  for (const [id, at] of Object.entries(lastConnected)) {
    if (at !== null && hostStates[id] === 'connected') {
      next[id] = Math.min(since[id] ?? at, at)
    }
  }
  return { hostStates, lastConnected, since: next }
}

/**
 * Whether a read made at `readAt` still says how a computer is. A reconnect the person never saw as an
 * outage leaves the last read standing until the next one lands, for a moment at most; a hidden Home reads
 * nothing, so its lists stand until it is back. After an outage that showed, only the new connection counts.
 */
export function useHomeReadsVouch(
  hostStates: Readonly<Record<string, ConnectionState>>,
  lastConnected: Readonly<Record<string, number | null>>,
  shown: boolean
): (hostId: string, readAt: number) => boolean {
  const [vouched, setVouched] = useState<Vouched>(() =>
    follow({ since: {} }, { hostStates, lastConnected })
  )
  if (shown && (vouched.hostStates !== hostStates || vouched.lastConnected !== lastConnected)) {
    setVouched(follow(vouched, { hostStates, lastConnected }))
  }
  const { since } = vouched
  const bridged = Object.keys(since)
    .filter((id) => since[id] < (vouched.lastConnected[id] ?? 0))
    .sort()
    .join('\n')
  const letGo = useCallback(
    (id: string) =>
      setVouched((last) => {
        const { [id]: _bridged, ...rest } = last.since
        return follow({ since: rest }, last)
      }),
    []
  )
  useEachExpires(shown ? bridged : '', CALM_STATUS_REVEAL_DELAY_MS, letGo)
  return useCallback(
    (hostId, readAt) => {
      const from = since[hostId] ?? lastConnected[hostId]
      return from != null && readAt >= from
    },
    [lastConnected, since]
  )
}
