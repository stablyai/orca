/** Busy errors from the remote install lock. */
export class RemoteInstallLockBusyError extends Error {
  constructor(lockDir: string, timeoutMs: number, reason = 'another install is still in progress') {
    super(
      `Could not acquire the install lock at ${lockDir} after ${Math.round(timeoutMs / 1000)}s; ${reason}.`
    )
    this.name = 'RemoteInstallLockBusyError'
  }
}

/** A cleanup claim outlived its wait: the slot may be mid-deletion, so callers must not reuse it. */
export class RemoteInstallLockGcClaimBusyError extends RemoteInstallLockBusyError {
  constructor(lockDir: string, timeoutMs: number) {
    super(lockDir, timeoutMs, 'a relay cleanup claim on this version is still held')
    this.name = 'RemoteInstallLockGcClaimBusyError'
  }
}
