import { useCallback } from 'react'

/**
 * What the reader does on the conversation that settles where they are: a press or key on its
 * content (a visual's frame reports its presses) or focus entering a visual's frame, which the frame
 * may report later than the window's focus returns.
 */
export function useNativeChatReaderActs(
  releaseEndPin: () => void,
  readerActed: () => void
): {
  onReaderAct: () => void
  onTranscriptFocus: (event: React.FocusEvent<HTMLDivElement>) => void
} {
  const onReaderAct = useCallback(() => {
    releaseEndPin()
    readerActed()
  }, [readerActed, releaseEndPin])
  const onTranscriptFocus = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (event.target instanceof HTMLIFrameElement) {
        readerActed()
      }
    },
    [readerActed]
  )
  return { onReaderAct, onTranscriptFocus }
}
