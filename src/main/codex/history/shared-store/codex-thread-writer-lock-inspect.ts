import { join } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { THREAD_LOCK_NAME } from './codex-thread-lock-probe-scripts'
import { startCodexThreadLockProbe, WRITER_LOCKS } from './codex-thread-writer-locks'

/** Inspects only this conversation and never removes or recreates writer-lock files. */
export async function probeCodexThreadWriterLock(
  codexHome: string,
  sessionId: string
): Promise<'held' | 'idle' | 'unknown'> {
  if (!THREAD_LOCK_NAME.test(`${sessionId}.lock`)) {
    return 'unknown'
  }
  const locksDir = join(codexHome, WRITER_LOCKS)
  try {
    if (!(await lstatIfPresent(locksDir))) {
      return 'idle'
    }
    const probe = await startCodexThreadLockProbe([locksDir], false, [sessionId], undefined, [], {
      inspect: true
    })
    return probe?.answer === 'held' || probe?.answer === 'idle' ? probe.answer : 'unknown'
  } catch {
    return 'unknown'
  }
}
