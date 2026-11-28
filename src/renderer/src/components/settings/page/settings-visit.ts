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
      if (controller.signal.aborted || callerSignal?.aborted) {
        return false
      }
      // Each prompt gets its own signal, linked to the visit and the caller only while it is open: the
      // long-lived visit signal holds no listener once a prompt is answered.
      const promptController = new AbortController()
      const abortPrompt = (): void => promptController.abort()
      controller.signal.addEventListener('abort', abortPrompt, { once: true })
      callerSignal?.addEventListener('abort', abortPrompt, { once: true })
      try {
        const answer = await prompt(promptController.signal)
        // An abort while the prompt was open (visit or caller) turns a late Discard into Cancel.
        return answer && !promptController.signal.aborted
      } finally {
        controller.signal.removeEventListener('abort', abortPrompt)
        callerSignal?.removeEventListener('abort', abortPrompt)
      }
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
