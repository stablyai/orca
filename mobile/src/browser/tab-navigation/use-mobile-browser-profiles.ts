import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { browserProfileListRead } from './mobile-session-browser-operations'

export type MobileBrowserProfile = { id: string; label: string }

const NO_PROFILES: readonly MobileBrowserProfile[] = []
// Avoid re-fetching across the brief drawer -> picker -> drawer handoff on the same host connection.
const PROFILE_LIST_REUSE_MS = 5_000
// Share an in-flight read per host connection so closing and reopening before reply never doubles the RPC.
const inFlightProfileReads = new WeakMap<
  RpcClient,
  Promise<readonly MobileBrowserProfile[] | null>
>()

function readHostBrowserProfiles(
  client: RpcClient
): Promise<readonly MobileBrowserProfile[] | null> {
  const existing = inFlightProfileReads.get(client)
  if (existing) {
    return existing
  }
  const request = browserProfileListRead
    .request(client, null, { timeoutMs: 10_000 })
    .then((reply) => {
      const verdict = browserProfileListRead.interpret(reply)
      return verdict.accepted ? verdict.value : null
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightProfileReads.get(client) === request) {
        inFlightProfileReads.delete(client)
      }
    })
  inFlightProfileReads.set(client, request)
  return request
}

/** The host's browser profiles while a sheet that names them is open; empty on older hosts. */
export function useMobileBrowserProfiles(
  client: RpcClient | null,
  enabled: boolean
): readonly MobileBrowserProfile[] {
  const [read, setRead] = useState<{
    client: RpcClient
    profiles: readonly MobileBrowserProfile[]
  } | null>(null)
  const lastFetchedRef = useRef<{ client: RpcClient; at: number } | null>(null)
  useEffect(() => {
    if (!client || !enabled) {
      return
    }
    const lastFetched = lastFetchedRef.current
    if (lastFetched?.client === client && Date.now() - lastFetched.at < PROFILE_LIST_REUSE_MS) {
      return
    }
    let current = true
    void readHostBrowserProfiles(client).then((profiles) => {
      if (!current) {
        return
      }
      if (profiles !== null) {
        lastFetchedRef.current = { client, at: Date.now() }
        setRead({ client, profiles })
      } else {
        lastFetchedRef.current = null
        setRead(null)
      }
    })
    return () => {
      current = false
    }
  }, [client, enabled])
  return client && read?.client === client ? read.profiles : NO_PROFILES
}
