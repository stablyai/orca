import { watchFileAcrossReplacementAsync } from '../../../ipc/filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

const INITIAL_RECOVERY_DELAY_MS = 30_000
const MAX_RECOVERY_DELAY_MS = 5 * 60_000

/** Keep every existing host profile's security settings current while Orca runs. */
export function watchClaudeProfileSettings(args: {
  ready: Promise<unknown>
  source: () => string
  refresh: () => Promise<void>
  retry: () => Promise<void>
}): () => void {
  let closed = false
  let stop: (() => void) | undefined
  void args.ready
    .then(async () => {
      if (closed) {
        return
      }
      const source = args.source()
      let refreshing: Promise<boolean> | null = null
      let refreshAgain = false
      let queuedFullRefresh = false
      let recoveryTimer: ReturnType<typeof setTimeout> | undefined
      let recoveryDelay = INITIAL_RECOVERY_DELAY_MS
      const requestRefresh = (retryOnly = false): Promise<boolean> => {
        if (closed) {
          return Promise.resolve(true)
        }
        if (refreshing) {
          refreshAgain = true
          queuedFullRefresh ||= !retryOnly
          return refreshing
        }
        refreshing = (async () => {
          let succeeded = true
          let retryOnlyForRun = retryOnly
          do {
            refreshAgain = false
            try {
              await (retryOnlyForRun ? args.retry() : args.refresh())
            } catch {
              succeeded = false
            }
            const fullQueued = queuedFullRefresh
            queuedFullRefresh = false
            retryOnlyForRun = !fullQueued
          } while (refreshAgain && !closed)
          return succeeded
        })().finally(() => {
          refreshing = null
        })
        return refreshing
      }
      const scheduleRecovery = (): void => {
        if (closed || recoveryTimer) {
          return
        }
        recoveryTimer = setTimeout(() => {
          recoveryTimer = undefined
          void recover()
        }, recoveryDelay)
        recoveryTimer.unref?.()
        recoveryDelay = Math.min(recoveryDelay * 2, MAX_RECOVERY_DELAY_MS)
      }
      const watcher = watchFileAcrossReplacementAsync(
        source,
        () => void requestRefresh().then(settleRecovery),
        (error) => {
          console.warn('[claude-profile] System default Claude settings watch failed:', error)
          scheduleRecovery()
        }
      )
      const settleRecovery = (succeeded: boolean): void => {
        if (closed) {
          return
        }
        if (!succeeded || !watcher.isBound()) {
          scheduleRecovery()
          return
        }
        clearTimeout(recoveryTimer)
        recoveryTimer = undefined
        recoveryDelay = INITIAL_RECOVERY_DELAY_MS
      }
      const recover = async (): Promise<void> => {
        if (closed) {
          return
        }
        await watcher.refresh()
        settleRecovery(await requestRefresh(true))
      }
      await watcher.refresh()
      settleRecovery(await requestRefresh())
      const close = (): void => {
        clearTimeout(recoveryTimer)
        recoveryTimer = undefined
        void watcher.close()
      }
      if (closed) {
        close()
      } else {
        stop = close
      }
    })
    .catch((error: unknown) => {
      if (!closed) {
        console.warn('[claude-profile] Could not watch System default Claude settings:', error)
      }
    })
  return () => {
    closed = true
    stop?.()
    stop = undefined
  }
}
