import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  peekStoredChatTranscript,
  readStoredChatTranscript
} from './mobile-native-chat-transcript-store'
import { flushChatTranscript } from './mobile-native-chat-transcript-writer'

// The same cap the boot read has: past it, the chat reads live without its stored copy.
const STORE_READ_WAIT_MS = 150
// A lost bridge reply can leave the same read pending across many visits.
const timedOutReads = new WeakSet<ReturnType<typeof readStoredChatTranscript>>()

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
  const [finished, setFinished] = useState<typeof request>(null)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    []
  )
  const reading =
    request !== null &&
    finished !== request &&
    peekStoredChatTranscript(request.identity) === undefined
  useEffect(() => {
    if (!reading || !request) {
      return
    }
    const read = readStoredChatTranscript(request.identity)
    if (timedOutReads.has(read)) {
      setFinished(request)
      return
    }
    let current = true
    const finish = () => {
      if (current) {
        setFinished(request)
      }
    }
    const wait = setTimeout(() => {
      timedOutReads.add(read)
      finish()
    }, STORE_READ_WAIT_MS)
    // The wait's cleanup drops `current`. A read that finishes after that still has to redraw.
    void read.then(() => {
      if (mounted.current) {
        setFinished(request)
        redraw()
      }
    })
    return () => {
      current = false
      clearTimeout(wait)
    }
  }, [request, reading])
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
  return reading
}
