import { DaemonRequestTimeoutError } from '../daemon/protocol/daemon-errors'
import { readProviderRelayErrorCode } from '../daemon/protocol/provider-relay-error'

/** A same-host reattach is tried this many times in all before its agent counts as lost. */
export const RELAY_ATTACH_ATTEMPTS = 3
/** The wait before each retry; a host stalled on spool I/O gets this long to catch up. */
export const RELAY_ATTACH_RETRY_DELAYS_MS = [1_000, 3_000] as const

export type RelayAttachRetry<T> = {
  /** Rechecked before every dispatch and after each reply: false (quit, hand-off, a newer
   *  transport) stops quietly. */
  current: () => boolean
  /** The daemon answering is the one the relay lives on; another one never gets the attach. */
  sameHost: () => boolean
  /** The cursor, read at each dispatch: a retry replays from what the client has taken since. */
  fromSeq: () => number
  attach: (fromSeq: number) => Promise<T>
  /** Only a timed-out attach whose daemon tags every event with its attach may be retried. */
  tagged: () => boolean
  /** The relay was removed (it ended); true once its kept outcome was delivered instead. */
  removed: () => Promise<boolean>
  sleep?: (ms: number) => Promise<void>
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

/**
 * A bounded same-host reattach (STA-19116). An attach that times out may still be installed and
 * still sending; a retry is safe only because each event names its attach, so the old one's stray
 * pieces, lines and exit are dropped and the retry replays from the same cursor.
 */
export async function retryRelayAttach<T>(
  retry: RelayAttachRetry<T>
): Promise<{ fromSeq: number; result: T } | null> {
  for (let attempt = 1; ; attempt += 1) {
    if (!retry.current()) {
      return null
    }
    if (!retry.sameHost()) {
      throw new Error('A different terminal host answered')
    }
    try {
      const cursor = retry.fromSeq()
      const result = await retry.attach(cursor)
      return retry.current() ? { fromSeq: cursor, result } : null
    } catch (error) {
      if (readProviderRelayErrorCode(error) === 'relay_not_found' && (await retry.removed())) {
        return null
      }
      if (!retry.current()) {
        return null
      }
      const timedOut = error instanceof DaemonRequestTimeoutError
      if (!timedOut || attempt >= RELAY_ATTACH_ATTEMPTS || !retry.tagged()) {
        throw error
      }
      await (retry.sleep ?? sleep)(RELAY_ATTACH_RETRY_DELAYS_MS[attempt - 1] ?? 3_000)
    }
  }
}
