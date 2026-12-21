import { useEffect, useEffectEvent, type RefObject } from 'react'
import { subscribeDictationComposerTargets } from './dictation-composer-registry'
import type { DictationKeptRecording } from './dictation-kept-recording'

/** A field with no draft scope takes no words once removed, so its recording finishes. */
export function useDictationFieldGoneStop(
  recording: boolean,
  keptRef: RefObject<DictationKeptRecording | null>,
  stop: () => void
): void {
  const onGone = useEffectEvent(stop)
  useEffect(() => {
    const target = recording ? keptRef.current?.target : null
    if (target?.kind !== 'composer' || target.scopeKey !== undefined) {
      return
    }
    const stopIfGone = (): void => {
      if (!target.root.isConnected) {
        onGone()
      }
    }
    stopIfGone()
    return subscribeDictationComposerTargets(stopIfGone)
  }, [recording, keptRef])
}
