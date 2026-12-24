import { stat } from 'node:fs'

const STALLED_POOL_EXIT_MS = 2_000

let exiting = false

/** `process.exit` joins libuv's workers, so a stalled pool (#68389) would keep the daemon alive forever. */
export function exitDaemonProcess(code: number): void {
  if (exiting) {
    return
  }
  exiting = true
  const forceExit = setTimeout(() => {
    // Registered last, so the log flush and other exit listeners still run.
    process.once('exit', () => process.kill(process.pid, 'SIGKILL'))
    process.exit(code)
  }, STALLED_POOL_EXIT_MS)
  stat(process.execPath, () => {
    clearTimeout(forceExit)
    process.exit(code)
  })
}
