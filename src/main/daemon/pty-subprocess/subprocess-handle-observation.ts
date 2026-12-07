import type * as pty from 'node-pty'
import type { DisposableNativePty } from './native-pty-spawn'

/** Rust descriptors belong to another process; retired node-pty descriptors may be recycled. */
export function readWorkerLifecycleMasterFd(
  proc: DisposableNativePty,
  live: boolean
): number | null {
  if (
    !live ||
    process.platform !== 'darwin' ||
    proc._writable === false ||
    ('isRustPtyHost' in proc && proc.isRustPtyHost === true) ||
    !('fd' in proc)
  ) {
    return null
  }
  const fd = proc.fd
  return typeof fd === 'number' && Number.isSafeInteger(fd) && fd >= 0 ? fd : null
}

export function hasAsyncForegroundGroupReader(
  proc: pty.IPty
): proc is pty.IPty & { getForegroundProcessGroupAsync(): Promise<number | null> } {
  return (
    'getForegroundProcessGroupAsync' in proc &&
    typeof proc.getForegroundProcessGroupAsync === 'function'
  )
}
