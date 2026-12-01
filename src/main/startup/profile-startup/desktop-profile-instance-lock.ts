/** Share orcad's profile lock to prevent concurrent desktop/serve writers; Electron's own instance lock cannot fence plain Node. */
import { acquireOrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock'
import type { OrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import { OrcadInstanceLockError } from '../../orcad/instance-lock/orcad-data-root-privacy'
import {
  writeStartupDiagnosticLine,
  type StartupDiagnosticSink
} from '../diagnostics/startup-diagnostics'

export type DesktopProfileLockResult =
  | { state: 'acquired'; lock: OrcadInstanceLock }
  | { state: 'held'; message: string }
  /** Fail closed on unreadable, foreign-identity, and other lock errors. */
  | { state: 'failed'; message: string }

export function acquireDesktopProfileInstanceLock(
  userDataPath: string,
  acquire: typeof acquireOrcadInstanceLock = acquireOrcadInstanceLock,
  write?: StartupDiagnosticSink,
  onExclusivityLost?: () => void
): DesktopProfileLockResult {
  try {
    const lock = acquire(userDataPath, {
      role: 'desktop',
      ...(onExclusivityLost ? { onExclusivityLost } : {})
    })
    // Best effort: a lock left by a dead pid is reclaimed on the next start anyway.
    process.once('exit', () => lock.release())
    return { state: 'acquired', lock }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    writeStartupDiagnosticLine(`[single-instance] ${message}`, write)
    // A holder this machine cannot judge may still be running: refusing keeps one writer.
    if (
      error instanceof OrcadInstanceLockError &&
      (error.code === 'orcad_instance_lock_held' ||
        error.code === 'orcad_instance_lock_holder_unverifiable')
    ) {
      return { state: 'held', message }
    }
    return { state: 'failed', message }
  }
}
