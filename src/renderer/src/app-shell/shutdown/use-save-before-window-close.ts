import { useEffect, useEffectEvent } from 'react'
import { isIntentionalAppRestartInProgress } from '../updates/updater-beforeunload'
import { registerWindowCloseGuard } from './window-close-request-coordinator'

// A stalled remote host must not trap a quit.
const CLOSE_SAVE_WAIT_MS = 2_000

/** A keyboard quit never blurs a field that saves on blur. Only a save that resolves false keeps the window open. */
export function useSaveBeforeWindowClose(save: () => Promise<boolean | void>): void {
  const saveLatest = useEffectEvent(save)
  useEffect(
    () =>
      registerWindowCloseGuard(async () => {
        if (isIntentionalAppRestartInProgress()) {
          return true
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLOSE_SAVE_WAIT_MS)
        })
        const saved = saveLatest().catch(() => undefined)
        const outcome = await Promise.race([saved, timeout])
        clearTimeout(timer)
        return outcome !== false
      }),
    []
  )
}
