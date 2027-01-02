import { access, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'

// Root userData, not a profile's: macOS answers for the whole login account on this computer.
const markerPath = (): string =>
  join(getAppEnvironment().getPath('userData'), 'cursor-keychain-allowed')

let lastWrite: Promise<void> = Promise.resolve()

/** Whether someone let Orca read Cursor's Keychain entry here, so a background read shouldn't ask. */
export async function isCursorKeychainAllowed(): Promise<boolean> {
  await lastWrite
  return access(markerPath()).then(
    () => true,
    () => false
  )
}

/** A failed save only means Orca waits for another click after a restart. */
export function rememberCursorKeychainAllowed(allowed: boolean): void {
  lastWrite = lastWrite
    .then(() => (allowed ? writeFile(markerPath(), '') : rm(markerPath(), { force: true })))
    .catch((error) => console.warn('[cursor-usage] Could not save the Keychain answer:', error))
}
