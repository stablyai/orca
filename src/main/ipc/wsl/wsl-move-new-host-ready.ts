/**
 * Move to a replaced distro's host, just after the user started the distro: the running list and
 * the host's server can lag the start by seconds. Wait for them, bounded, but only while a fresh
 * read says the distro runs; nothing here starts it.
 */
export const WSL_MOVE_NEW_HOST_READY_WAIT_MS = 60_000
const RETRY_EVERY_MS = 2_000

export type WslMoveNewHostRead<T> = T | 'stopped' | null

export async function readWslMoveNewHostWhenReady<T>(ports: {
  readOnce: () => Promise<WslMoveNewHostRead<T>>
  /** A running-list read started after the call; 'unverifiable' keeps waiting. */
  runningState: () => Promise<'running' | 'stopped' | 'unverifiable'>
  now: () => number
  sleep: (ms: number) => Promise<void>
}): Promise<WslMoveNewHostRead<T>> {
  const deadline = ports.now() + WSL_MOVE_NEW_HOST_READY_WAIT_MS
  for (;;) {
    const read = await ports.readOnce()
    if (read !== 'stopped' && read !== null) {
      return read
    }
    if (ports.now() >= deadline || (await ports.runningState()) === 'stopped') {
      return read
    }
    await ports.sleep(RETRY_EVERY_MS)
  }
}
