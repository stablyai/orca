import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * One Settings visit (one mount). Every discard prompt the visit asks is bound to it: ending the visit closes
 * an open prompt as Cancel, and an answer that still arrives afterwards counts as Cancel, so an old Discard can
 * never clear drafts, close, change the query, navigate or move focus in a later visit.
 */
export type SettingsVisit = {
  readonly signal: AbortSignal
  isCurrent: () => boolean
  ask: (
    prompt: (signal: AbortSignal) => Promise<boolean>,
    callerSignal?: AbortSignal
  ) => Promise<boolean>
  end: () => void
}

export function createSettingsVisit(): SettingsVisit {
  const controller = new AbortController()
  return {
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    ask: async (prompt, callerSignal) => {
      if (controller.signal.aborted) {
        return false
      }
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, controller.signal])
        : controller.signal
      const answer = await prompt(signal)
      return answer && !controller.signal.aborted
    },
    end: () => controller.abort()
  }
}

/**
 * One visit per mount: unmount closes every open discard prompt as Cancel and fences its continuation, so a
 * late answer from a closed Settings can't discard, close, search, navigate or focus in a later visit.
 */
export function useSettingsVisit(): {
  askInVisit: SettingsVisit['ask']
  captureSettingsVisit: () => () => boolean
} {
  const visitRef = useRef<SettingsVisit | null>(null)
  useLayoutEffect(() => {
    const visit = createSettingsVisit()
    visitRef.current = visit
    return () => visit.end()
  }, [])
  // A prompt asked before the visit mounted (or after it ended) answers Cancel.
  const askInVisit = useCallback<SettingsVisit['ask']>(
    (prompt, callerSignal) => visitRef.current?.ask(prompt, callerSignal) ?? Promise.resolve(false),
    []
  )
  // Captures the visit an action starts in; the returned check is false once that visit has ended, so a
  // caller re-asks it after every await before discarding, closing, searching, navigating or focusing.
  const captureSettingsVisit = useCallback((): (() => boolean) => {
    const visit = visitRef.current
    return () => visit?.isCurrent() === true
  }, [])
  return { askInVisit, captureSettingsVisit }
}
