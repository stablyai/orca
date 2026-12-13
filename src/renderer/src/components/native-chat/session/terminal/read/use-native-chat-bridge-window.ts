import { useCallback, useEffect, useRef } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewMemory
} from '../../../pane/ownership/native-chat-view-memory'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'

function resolvedWindow(saved: number | undefined): number {
  return Math.max(NATIVE_CHAT_INITIAL_LIMIT, saved ?? NATIVE_CHAT_INITIAL_LIMIT)
}

/** Keeps a bridge transcript's expanded read window per tab-transcript across unmounts. */
export function useNativeChatBridgeWindow(sourceKey: string) {
  const { saved, write } = useNativeChatViewMemory<number>(
    `bridge-window:${sourceKey}`,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const limitRef = useRef(resolvedWindow(saved))
  const retainedSourceKeyRef = useRef(sourceKey)
  useEffect(
    () => () => {
      write(limitRef.current > NATIVE_CHAT_INITIAL_LIMIT ? limitRef.current : undefined)
    },
    [write]
  )
  const syncSource = useCallback(() => {
    const sourceChanged = retainedSourceKeyRef.current !== sourceKey
    retainedSourceKeyRef.current = sourceKey
    if (sourceChanged) {
      limitRef.current = resolvedWindow(saved)
    }
    return sourceChanged
  }, [saved, sourceKey])
  const resetWindow = useCallback(() => {
    limitRef.current = NATIVE_CHAT_INITIAL_LIMIT
    write(undefined)
  }, [write])
  return { limitRef, syncSource, resetWindow }
}
