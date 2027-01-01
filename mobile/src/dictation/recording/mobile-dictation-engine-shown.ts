import { useState } from 'react'
import type { MobileDictationEngineShown } from './mobile-dictation-session-state'

export type ShowMobileDictationEngine = (kind: MobileDictationEngineShown['kind']) => void

// The engine the UI shows by the timer: set when an engine starts hearing, cleared when the dictation ends.
export function useMobileDictationEngineShown() {
  const [shown, setShown] = useState<MobileDictationEngineShown | null>(null)
  const [show] = useState(
    (): ShowMobileDictationEngine => (kind) =>
      setShown((current) =>
        current?.kind === kind ? current : { kind, movedAt: current ? Date.now() : null }
      )
  )
  const [clear] = useState(() => () => setShown(null))
  return { shown, show, clear }
}
