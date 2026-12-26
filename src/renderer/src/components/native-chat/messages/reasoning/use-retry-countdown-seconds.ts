import { useCallback, useSyncExternalStore } from 'react'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { remainingNativeChatRetrySeconds } from '../../../../../../shared/native-chat/transcript/turns/native-chat-retry-status'

/** Single self-terminating countdown timer: runs only while `retryAt` is in the future and visible. */
export function useRetryCountdownSeconds(retryAt: number | undefined): number {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (retryAt === undefined || !Number.isFinite(retryAt)) {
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
        if (!isWindowVisible()) {
          return
        }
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
      const onVisibilityChange = (): void => {
        if (isWindowVisible()) {
          notify()
          schedule()
        } else {
          stop()
        }
      }
      schedule()
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', onVisibilityChange)
      }
      return () => {
        stop()
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibilityChange)
        }
      }
    },
    [retryAt]
  )
  const getSnapshot = useCallback(
    () => remainingNativeChatRetrySeconds(retryAt, Date.now()),
    [retryAt]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
