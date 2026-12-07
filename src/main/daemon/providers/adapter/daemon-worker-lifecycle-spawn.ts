import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'

/** Every selected launch closes on failure, even before connection or binding admission. */
export async function withDaemonWorkerLifecycleSpawn<T>(
  options: PtySpawnOptions,
  spawn: (options: PtySpawnOptions) => Promise<T>
): Promise<T> {
  const launch = options.workerLifecycle
  if (!launch) {
    return spawn(options)
  }
  const abort = new AbortController()
  let closed = false
  const onClosed = (): void => {
    if (closed) {
      return
    }
    closed = true
    try {
      launch.onClosed()
    } catch {
      // An observer cannot replace the spawn error or interrupt transport revocation.
    }
  }
  try {
    return await spawn({
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal,
      workerLifecycle: {
        plan: launch.plan,
        attach: (control) => launch.attach(control),
        onEvent: (event) => launch.onEvent(event),
        onClosed
      }
    })
  } catch (error) {
    abort.abort()
    onClosed()
    throw error
  }
}
