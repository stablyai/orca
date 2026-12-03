// Live mail in the Hotel: one stream per computer while the tab is visible. Only mail stored after a
// computer's stream opens is shown; hiding the tab drops the streams and everything shown, so nothing
// replays. Another computer coming or going never reopens a healthy computer's stream.
import { useEffect, useRef, useState } from 'react'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { HotelMailTrafficFrame } from '../../../../shared/orchestration/hotel/hotel-mail-traffic'
import type { HotelResident } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import {
  addHotelMail,
  EMPTY_HOTEL_MAIL,
  expireHotelMail,
  hotelMailNextExpiry,
  indexHotelResidentAddresses,
  resolveHotelMailParty,
  type HotelMailState
} from './model/hotel-mail'

export const HOTEL_MAIL_METHOD = 'orchestration.mailTrafficSubscribe'
const RETRY_MS = 5_000

/** What the Hotel can say about one computer's mail. */
export type HotelMailHostStatus =
  | 'connecting'
  | 'live'
  /** The computer runs an Orca without the mail stream. */
  | 'unsupported'
  /** The computer refused this window the stream. */
  | 'refused'
  | 'unavailable'

/** Whose mailbox a stream reads: this app's (local and its SSH hosts) or a paired server's. */
function mailTargetOf(hostId: string): RuntimeClientTarget | null {
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'local') {
    return { kind: 'local' }
  }
  return parsed?.kind === 'runtime'
    ? { kind: 'environment', environmentId: parsed.environmentId }
    : null
}

export function useHotelMail(args: {
  active: boolean
  hosts: ReadonlyMap<string, HotelHostInfo>
  residents: readonly HotelResident[]
}): { mail: HotelMailState; status: ReadonlyMap<string, HotelMailHostStatus> } {
  const [mail, setMail] = useState<HotelMailState>(EMPTY_HOTEL_MAIL)
  const [status, setStatus] = useState<ReadonlyMap<string, HotelMailHostStatus>>(new Map())
  // Read by stream callbacks; updated after each render, never during one.
  const residentsRef = useRef(args.residents)
  useEffect(() => {
    residentsRef.current = args.residents
  }, [args.residents])
  const indexRef = useRef<{
    residents: readonly HotelResident[]
    index: ReturnType<typeof indexHotelResidentAddresses>
  } | null>(null)

  // Mail streams follow answering mailbox hosts; SSH hosts' mail is stored by this app.
  const streamHosts = [...args.hosts.values()]
    .filter((host) => host.available && mailTargetOf(host.id) !== null)
    .map((host) => host.id)
    .sort()
  const streamKey = args.active ? streamHosts.join('\n') : ''
  const reconcileRef = useRef<((hostIds: readonly string[]) => void) | null>(null)

  // One set of streams per visit: hosts coming and going open and close only their own stream, so a
  // healthy host's cursor is never reset by another host's availability.
  useEffect(() => {
    if (!args.active) {
      // Leaving drops what was shown; the next visit starts from fresh mail only.
      setMail(EMPTY_HOTEL_MAIL)
      setStatus(new Map())
      return
    }
    let disposed = false
    const closers = new Map<string, () => void>()
    const retries = new Map<string, ReturnType<typeof setTimeout>>()
    // The current stream of each host; a replaced or closed one is ignored from then on.
    const streams = new Map<string, object>()
    const report = (hostId: string, next: HotelMailHostStatus | null): void => {
      if (!disposed) {
        setStatus((previous) => {
          if ((previous.get(hostId) ?? null) === next) {
            return previous
          }
          const updated = new Map(previous)
          if (next === null) {
            updated.delete(hostId)
          } else {
            updated.set(hostId, next)
          }
          return updated
        })
      }
    }
    const indexNow = (): ReturnType<typeof indexHotelResidentAddresses> => {
      const current = residentsRef.current
      const cached = indexRef.current
      if (cached?.residents === current) {
        return cached.index
      }
      const index = indexHotelResidentAddresses(current)
      indexRef.current = { residents: current, index }
      return index
    }
    const close = (hostId: string): void => {
      streams.delete(hostId)
      clearTimeout(retries.get(hostId))
      retries.delete(hostId)
      closers.get(hostId)?.()
      closers.delete(hostId)
    }
    const open = (hostId: string): void => {
      const target = mailTargetOf(hostId)
      if (disposed || !target) {
        return
      }
      report(hostId, 'connecting')
      const stream = {}
      streams.set(hostId, stream)
      const current = (): boolean => !disposed && streams.get(hostId) === stream
      const lose = (error?: unknown): void => {
        if (!current()) {
          return
        }
        close(hostId)
        if (error !== undefined && hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          report(hostId, 'unsupported')
          return
        }
        if (
          error !== undefined &&
          (hasRuntimeRpcErrorCode(error, 'owner_required') ||
            hasRuntimeRpcErrorCode(error, 'forbidden'))
        ) {
          report(hostId, 'refused')
          return
        }
        report(hostId, 'unavailable')
        retries.set(
          hostId,
          setTimeout(() => open(hostId), RETRY_MS)
        )
      }
      void subscribeRuntimeRpc(
        target,
        HOTEL_MAIL_METHOD,
        {},
        {
          onEvent: (frame) => {
            const parsed = HotelMailTrafficFrame.safeParse(frame)
            if (!current() || !parsed.success) {
              return
            }
            const data = parsed.data
            if (data.type === 'ready') {
              report(hostId, 'live')
              return
            }
            if (data.type === 'end') {
              lose()
              return
            }
            const index = indexNow()
            const message = data.message
            setMail((previous) =>
              addHotelMail(previous, {
                hostId,
                message,
                from: resolveHotelMailParty(hostId, message.from, index),
                to: resolveHotelMailParty(hostId, message.to, index),
                now: Date.now()
              })
            )
          },
          onError: lose,
          onClose: () => lose()
        }
      ).then((handle) => {
        if (current()) {
          closers.set(hostId, handle.unsubscribe)
        } else {
          handle.unsubscribe()
        }
      }, lose)
    }
    const wanted = new Set<string>()
    reconcileRef.current = (hostIds) => {
      const next = new Set(hostIds)
      for (const hostId of wanted) {
        if (!next.has(hostId)) {
          wanted.delete(hostId)
          close(hostId)
          report(hostId, null)
        }
      }
      for (const hostId of next) {
        if (!wanted.has(hostId)) {
          wanted.add(hostId)
          open(hostId)
        }
      }
    }
    return () => {
      disposed = true
      reconcileRef.current = null
      for (const hostId of [...streams.keys(), ...retries.keys()]) {
        close(hostId)
      }
    }
  }, [args.active])

  useEffect(() => {
    reconcileRef.current?.(streamKey ? streamKey.split('\n') : [])
  }, [args.active, streamKey])

  // One timer for the next exchange to expire; any change to the mail reschedules it.
  const nextExpiry = hotelMailNextExpiry(mail)
  useEffect(() => {
    if (nextExpiry === null) {
      return
    }
    const timer = setTimeout(
      () => setMail((previous) => expireHotelMail(previous, Math.max(Date.now(), nextExpiry))),
      Math.max(0, nextExpiry - Date.now())
    )
    return () => clearTimeout(timer)
  }, [nextExpiry])

  // Every computer the window lists has a mail status, whether or not a stream is open for it.
  const coverage = new Map<string, HotelMailHostStatus>()
  if (args.active) {
    for (const host of args.hosts.values()) {
      coverage.set(host.id, hotelMailCoverage(host, status))
    }
  }
  return { mail, status: coverage }
}

/** A computer's mail status. One that does not answer cannot be observed: an SSH host's agents send
 *  through its relay, which is down with it. An answering SSH host's mail is stored in this app's
 *  mailbox, so it is as observed as the local stream. */
export function hotelMailCoverage(
  host: HotelHostInfo,
  streams: ReadonlyMap<string, HotelMailHostStatus>
): HotelMailHostStatus {
  if (!host.available) {
    return 'unavailable'
  }
  if (parseExecutionHostId(host.id)?.kind === 'ssh') {
    return streams.get('local') ?? 'connecting'
  }
  return streams.get(host.id) ?? 'connecting'
}
