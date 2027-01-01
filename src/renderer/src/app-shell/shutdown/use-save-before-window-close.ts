import { useEffect, useEffectEvent } from 'react'
import { isIntentionalAppRestartInProgress } from '../updates/updater-beforeunload'
import {
  registerWindowCloseGuard,
  type WindowCloseAnswer
} from './window-close-request-coordinator'

// A stalled remote host must not trap a quit.
const CLOSE_SAVE_WAIT_MS = 2_000

/**
 * A keyboard quit never blurs a field that saves on blur, and an automatic reload or update never unmounts it.
 * Only a save that resolves false or 'stay' keeps the window open, and only while `closeWaits`.
 */
export function useSaveBeforeWindowClose(
  draft: unknown,
  save: (automatic: boolean, closeWaits: () => boolean) => Promise<WindowCloseAnswer | void>
): void {
  const latestDraft = useEffectEvent(() => draft)
  const saveLatest = useEffectEvent(save)
  useEffect(() => {
    const saveWithinLimit = async (automatic: boolean): Promise<WindowCloseAnswer> => {
      if (isIntentionalAppRestartInProgress()) {
        return true
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          resolve()
        }, CLOSE_SAVE_WAIT_MS)
      })
      const saveAll = async (): Promise<WindowCloseAnswer | void> => {
        for (;;) {
          const saving = latestDraft()
          const outcome = await saveLatest(automatic, () => !timedOut).catch(() => undefined)
          // The field stays editable meanwhile, so text typed during a save needs its own.
          if (outcome === false || timedOut || latestDraft() === saving) {
            return outcome
          }
        }
      }
      const outcome = await Promise.race([saveAll(), timeout])
      clearTimeout(timer)
      return outcome ?? true
    }
    const unregisterCloseGuard = registerWindowCloseGuard(() => saveWithinLimit(false))
    const unregisterAutomatic = window.api.app.onAutomaticUnload(
      async () => (await saveWithinLimit(true)) !== false
    )
    return () => {
      unregisterCloseGuard()
      unregisterAutomatic()
    }
  }, [])
}
