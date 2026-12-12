import { watchFileAcrossReplacement } from '../../../ipc/filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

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
      let refreshing: Promise<void> | null = null
      let refreshAgain = false
      let queuedFullRefresh = false
      const requestRefresh = (retryOnly = false): void => {
        if (closed) {
          return
        }
        if (refreshing) {
          refreshAgain = true
          queuedFullRefresh ||= !retryOnly
          return
        }
        refreshing = (async () => {
          let retryOnlyForRun = retryOnly
          do {
            refreshAgain = false
            await (retryOnlyForRun ? args.retry() : args.refresh()).catch(() => undefined)
            const fullQueued = queuedFullRefresh
            queuedFullRefresh = false
            retryOnlyForRun = !fullQueued
          } while (refreshAgain && !closed)
        })().finally(() => {
          refreshing = null
        })
      }
      const watcher = watchFileAcrossReplacement(
        source,
        () => requestRefresh(),
        (error) =>
          console.warn('[claude-profile] System default Claude settings watch failed:', error),
        { deferInitialBind: true }
      )
      const sweep = setInterval(
        () => void watcher.refresh().finally(() => requestRefresh(true)),
        30_000
      )
      sweep.unref?.()
      await watcher.refresh()
      requestRefresh()
      const close = (): void => {
        clearInterval(sweep)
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
