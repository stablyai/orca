import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const POLL_MS = 1_000
/** How long whoever asks waits before ending the server itself; an older request has nobody behind it. */
export const SERVE_STOP_ASK_WAIT_MS = 30_000

type SetRepeating = (callback: () => void, ms: number) => () => void

/** On Windows a supervisor owns its server over IPC and stops it by disconnecting: there is no signal to send. */
export function supervisorOwnsServerOverIpc(supervise: boolean | undefined): boolean {
  return supervise === true && process.platform === 'win32'
}

/** Windows gives a running process no signal a supervisor could catch, so a stop is asked for through this file. */
function serveStopRequestPath(userDataPath: string): string {
  return join(userDataPath, 'serve-service', 'stop-request')
}

export function requestServeStop(userDataPath: string): void {
  const path = serveStopRequestPath(userDataPath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${new Date().toISOString()}\n`)
}

export function clearServeStopRequest(userDataPath: string): void {
  rmSync(serveStopRequestPath(userDataPath), { force: true })
}

/** Calls `onStop` once when a stop is asked for, including one made while this supervisor was still starting. */
export function watchServeStopRequest(
  userDataPath: string,
  onStop: () => void,
  setRepeating: SetRepeating
): () => void {
  const path = serveStopRequestPath(userDataPath)
  // Ignored, not removed: removing it could take a request written in the same moment.
  const leftover = Date.now() - SERVE_STOP_ASK_WAIT_MS
  let asked = false
  return setRepeating(() => {
    const written = asked ? undefined : statSync(path, { throwIfNoEntry: false })?.mtimeMs
    if (written === undefined || written <= leftover) {
      return
    }
    asked = true
    rmSync(path, { force: true })
    onStop()
  }, POLL_MS)
}

/**
 * Calls `listener` when the supervisor is told to stop. A Windows service cannot be sent SIGTERM, so its stop request
 * is answered as one, here and by the child's supervision.
 */
export function listenForServeStop(
  listener: () => void,
  userDataPath: string,
  setRepeating: SetRepeating
): () => void {
  const signals: NodeJS.Signals[] =
    process.platform === 'linux' ? ['SIGINT', 'SIGTERM', 'SIGHUP'] : ['SIGINT', 'SIGTERM']
  signals.forEach((signal) => process.on(signal, listener))
  const stopWatching =
    process.platform === 'win32'
      ? watchServeStopRequest(userDataPath, () => process.emit('SIGTERM', 'SIGTERM'), setRepeating)
      : () => {}
  return () => {
    stopWatching()
    signals.forEach((signal) => process.off(signal, listener))
  }
}
