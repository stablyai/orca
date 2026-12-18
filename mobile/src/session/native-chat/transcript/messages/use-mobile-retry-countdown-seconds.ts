import { useCallback, useSyncExternalStore } from 'react'
import { remainingNativeChatRetrySeconds } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-retry-status'
import { useAppActive } from '../../../../hooks/use-now'
import { useRouteShown } from '../../../../navigation/route-shown'

/** Single self-terminating countdown timer: runs only while `retryAt` is in the future and visible. */
export function useMobileRetryCountdownSeconds(retryAt: number | undefined): number {
  const appActive = useAppActive()
  const shown = useRouteShown()
  const running = appActive && shown && retryAt !== undefined && Number.isFinite(retryAt)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!running || retryAt === undefined) {
        return () => {}
      }
      let timer: ReturnType<typeof setTimeout> | null = null
      const stop = (): void => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
      }
      const schedule = (): void => {
        stop()
        const remainingMs = retryAt - Date.now()
        if (remainingMs <= 0) {
          return
        }
        const nextTickMs = ((remainingMs - 1) % 1000) + 1
        timer = setTimeout(() => {
          timer = null
          notify()
          schedule()
        }, nextTickMs)
      }
      schedule()
      return stop
    },
    [retryAt, running]
  )
  const getSnapshot = useCallback(
    () => remainingNativeChatRetrySeconds(retryAt, Date.now()),
    [retryAt]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
