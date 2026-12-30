import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  boundNativeChatWindow,
  replaceList,
  type NativeChatMerger
} from '../../../../../../../shared/native-chat/transcript/streaming/native-chat-merge'
import { NATIVE_CHAT_INITIAL_LIMIT } from '@/runtime/native-chat/session-read/native-chat-pagination'
import type { ReadState } from './native-chat-live-session-contract'
import type { NativeChatSessionTransport } from './native-chat-session-transport'
import { pruneRowUpdates, trimReadWindow } from './native-chat-row-updates'

/** Holds history under a browsing reader, and drops back to the live window once nobody holds it. */
export function useNativeChatHistoryTrim({
  sessionId,
  transport,
  read,
  historyHoldsRef,
  appendMergerRef,
  limitRef,
  latestEnabled,
  latestSessionId,
  latestTransport,
  transcriptEpochRef,
  setOlderHistoryGeneration,
  setLoadingEarlier,
  setRead,
  setHasMore,
  setAppended,
  setUpdates
}: {
  sessionId: string | null
  transport: NativeChatSessionTransport
  read: ReadState
  /** Views browsing or selecting history; live rows are not evicted under them. */
  historyHoldsRef: RefObject<number>
  appendMergerRef: RefObject<NativeChatMerger>
  limitRef: RefObject<number>
  latestEnabled: RefObject<boolean>
  latestSessionId: RefObject<string | null>
  latestTransport: RefObject<NativeChatSessionTransport>
  transcriptEpochRef: RefObject<number>
  setOlderHistoryGeneration: Dispatch<SetStateAction<number>>
  setLoadingEarlier: Dispatch<SetStateAction<boolean>>
  setRead: Dispatch<SetStateAction<ReadState>>
  setHasMore: Dispatch<SetStateAction<boolean>>
  setAppended: Dispatch<SetStateAction<NativeChatMessage[]>>
  setUpdates: Dispatch<SetStateAction<ReadonlyMap<string, NativeChatMessage>>>
}) {
  const retainHistory = useCallback(() => {
    historyHoldsRef.current += 1
    let held = true
    return () => {
      if (held) {
        held = false
        historyHoldsRef.current -= 1
      }
    }
  }, [historyHoldsRef])

  const trimHistory = useCallback((): boolean | void => {
    if (historyHoldsRef.current > 0) {
      return false
    }
    if (
      !latestEnabled.current ||
      latestSessionId.current !== sessionId ||
      latestTransport.current !== transport
    ) {
      return
    }
    limitRef.current = NATIVE_CHAT_INITIAL_LIMIT
    // Retire pagination without closing the independently owned live stream.
    transcriptEpochRef.current += 1
    setOlderHistoryGeneration(transcriptEpochRef.current)
    setLoadingEarlier(false)
    const merger = appendMergerRef.current
    const bounded = boundNativeChatWindow(merger.list, NATIVE_CHAT_INITIAL_LIMIT)
    const trimmedAppend = bounded !== merger.list
    setRead((current) => trimReadWindow(current, trimmedAppend, NATIVE_CHAT_INITIAL_LIMIT))
    if (trimmedAppend) {
      replaceList(merger, bounded)
      setAppended(merger.list)
    }
    setUpdates((current) =>
      pruneRowUpdates(current, read, trimmedAppend, bounded, NATIVE_CHAT_INITIAL_LIMIT)
    )
    if (
      trimmedAppend ||
      (read.phase === 'ready' && read.messages.length > NATIVE_CHAT_INITIAL_LIMIT)
    ) {
      setHasMore(true)
    }
  }, [
    read,
    sessionId,
    transport,
    historyHoldsRef,
    appendMergerRef,
    limitRef,
    latestEnabled,
    latestSessionId,
    latestTransport,
    transcriptEpochRef,
    setOlderHistoryGeneration,
    setLoadingEarlier,
    setRead,
    setHasMore,
    setAppended,
    setUpdates
  ])

  return { retainHistory, trimHistory }
}
