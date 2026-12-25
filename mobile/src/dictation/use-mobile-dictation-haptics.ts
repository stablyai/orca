import { useCallback } from 'react'
import { triggerSelection } from '../platform/haptics/haptics'
import type { UseMobileDictationResult } from './recording/mobile-dictation-session-state'

/** A stop that ticks. The start's bump fires on the press, in the host's start. */
export function useMobileDictationHaptics(dictation: UseMobileDictationResult): () => void {
  const { stop } = dictation
  return useCallback(() => {
    triggerSelection()
    void stop()
  }, [stop])
}
