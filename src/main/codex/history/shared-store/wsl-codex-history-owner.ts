import { finished } from 'node:stream/promises'

/** The guest owns retirement even if Windows can only kill its wsl.exe wrapper. */
export function watchWslHistoryOwner(waitForIndexer: () => Promise<void>): {
  signal: AbortSignal
  release: () => void
} {
  const controller = new AbortController()
  let released = false
  let grace: ReturnType<typeof setTimeout> | undefined
  const stop = async (): Promise<void> => {
    if (released) {
      return
    }
    controller.abort()
    // The indexer can still write until its supervisor reaps it. Keep the publication lock.
    await waitForIndexer()
    if (!released) {
      // A stuck kernel read must not keep this process's ledger and publication locks alive.
      grace = setTimeout(() => process.kill(process.pid, 'SIGKILL'), 1_500)
      grace.unref()
    }
  }
  void finished(process.stdin, { cleanup: true }).then(stop, stop)
  process.stdin.resume()
  return {
    signal: controller.signal,
    release: () => {
      released = true
      clearTimeout(grace)
      process.stdin.destroy()
    }
  }
}
