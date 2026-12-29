import { useEffect, useMemo, useRef, useState } from 'react'
import { sharedPromiseSettlementWaiters } from '../../../../../../src/shared/concurrency/promise-settlement-waiters'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript
} from './mobile-native-chat-transcript-store'
import { flushChatTranscript } from './mobile-native-chat-transcript-writer'

// The same cap the boot read has: past it, the chat reads live without its stored copy.
const STORE_READ_WAIT_MS = 150

/**
 * Wait for the phone's stored copy until the read finishes or times out. Flush the chat's
 * last snapshot when its turn settles and when the chat closes. The store flushes on hidden.
 */
export function useStoredChatTranscript(args: {
  identity: string | null
  // False when this page already holds the chat, so there is nothing to read.
  read: boolean
  turnSettled: boolean
}): boolean {
  const { identity, turnSettled } = args
  // A refusal releases this wait, but a later visit can still read the copy.
  const request = useMemo(
    () => (args.read && identity !== null ? { identity } : null),
    [args.read, identity]
  )
  const timedOut = useRef<WeakSet<Promise<unknown>> | null>(null)
  const [released, setReleased] = useState<{ request: typeof request } | null>(null)
  const unread = request !== null && peekStoredChatTranscript(request.identity) === undefined
  useEffect(() => {
    if (!unread || !request) {
      return
    }
    const read = readStoredChatTranscript(request.identity)
    const observer = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const release = () => {
      clearTimeout(timer)
      setReleased({ request })
    }
    if (timedOut.current?.has(read)) {
      release()
    } else {
      timer = setTimeout(() => {
        timedOut.current ??= new WeakSet()
        timedOut.current.add(read)
        release()
      }, STORE_READ_WAIT_MS)
    }
    // Stop blocking the live stream at the cap, but still paint a late copy while offline.
    void sharedPromiseSettlementWaiters(read)
      .wait({ signal: observer.signal, onFulfilled: release })
      .catch(() => {})
    return () => {
      observer.abort()
      clearTimeout(timer)
    }
  }, [request, unread])
  useEffect(() => {
    if (turnSettled && identity !== null) {
      flushChatTranscript(identity)
    }
  }, [identity, turnSettled])
  useEffect(
    () => () => {
      if (identity !== null) {
        flushChatTranscript(identity)
      }
    },
    [identity]
  )
  return unread && released?.request !== request
}
