import { useLayoutEffect } from 'react'
import { isHostNotConnectedError, shouldRetryHostQuery } from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'

/** The desktop never starts a server it stopped for being idle for a read marked this way. */
export const POLL_OPTIONS: SendRequestOptions = { envelope: { idlePassive: true } }

const TAP_COVERS_MS = 30_000
const taps = new Map<string, number>()

export function noteReadTap(key: string): void {
  taps.set(key, performance.now())
}

/** Notes a tap whenever `key` or `tap` changes; null is a view nobody tapped. */
export function useReadTap(key: string, tap: string | null): void {
  useLayoutEffect(() => {
    if (tap === null) {
      return
    }
    noteReadTap(key)
    return () => {
      taps.delete(key)
    }
  }, [key, tap])
}

/** A marked read the server's desktop refused: the last answer still stands. */
export class PollRefusedError extends Error {}

/** One tap covers one server read; every other one goes out marked as a poll. */
export async function readAfterTap<T>(
  client: RpcClient,
  key: string,
  read: (options?: SendRequestOptions) => Promise<T>
): Promise<T> {
  // Only a view that routes to a server behind the desktop has a route.
  if (client.requestRoute === undefined) {
    return read()
  }
  const at = taps.get(key)
  taps.delete(key)
  const tapped = at !== undefined && performance.now() - at < TAP_COVERS_MS
  try {
    return await read(tapped ? undefined : POLL_OPTIONS)
  } catch (error) {
    // Lost with the connection, so the read after the reconnect is still the tap's.
    if (tapped && (isHostNotConnectedError(error) || shouldRetryHostQuery(0, error))) {
      taps.set(key, at)
    }
    const message = error instanceof Error ? error.message : ''
    throw !tapped && message.startsWith('remote_runtime_unavailable: ')
      ? new PollRefusedError(message)
      : error
  }
}
