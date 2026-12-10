import { watchFileAcrossReplacement } from '../../../ipc/filesystem/watcher-process/native-subscriptions/rebinding-file-watch'

/** Keep every existing host profile's security settings current while Orca runs. */
export function watchClaudeProfileSettings(args: {
  ready: Promise<unknown>
  source: () => string
  refresh: () => Promise<void>
}): () => void {
  let closed = false
  let stop: (() => void) | undefined
  void args.ready
    .then(() => {
      if (closed) {
        return
      }
      const source = args.source()
      const watcher = watchFileAcrossReplacement(
        source,
        () => void args.refresh().catch(() => undefined),
        (error) =>
          console.warn('[claude-profile] System default Claude settings watch failed:', error)
      )
      const sweep = setInterval(() => void watcher.refresh(), 30_000)
      sweep.unref?.()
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
