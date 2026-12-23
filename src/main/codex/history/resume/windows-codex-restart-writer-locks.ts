import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  holdThreadLockFolders,
  startCodexThreadLockProbe,
  WRITER_LOCKS,
  type ThreadLockFoldersHold
} from '../shared-store/codex-thread-writer-locks'

export async function resolveWriterLockDirs(homes: readonly string[], create: boolean) {
  const dirs = new Map<string, string>()
  for (const home of new Set(homes)) {
    const locks = join(home, WRITER_LOCKS)
    if (create) {
      await mkdir(locks, { recursive: true })
    }
    const physical = await realpath(locks)
    dirs.set(normalizeRuntimePathForComparison(physical), physical)
  }
  return [...dirs.values()]
}

export async function probeWindowsCodexThreadWriter(
  dirs: string[],
  threadIds: string[],
  mode: 'check' | 'wait'
) {
  try {
    return (
      await startCodexThreadLockProbe(dirs, false, [], undefined, threadIds, {
        windowsWriterProbe: mode
      })
    )?.answer
  } catch {
    return undefined
  }
}

export class WindowsWriterHold {
  private hold: ThreadLockFoldersHold | null = null
  private releasePromise: Promise<void> | null = null

  set(hold: ThreadLockFoldersHold | null): void {
    this.hold = hold
  }

  get active(): boolean {
    return this.hold !== null
  }

  release(): Promise<void> {
    if (this.releasePromise) {
      return this.releasePromise
    }
    const hold = this.hold
    this.hold = null
    this.releasePromise = hold ? hold.release() : Promise.resolve()
    return this.releasePromise
  }
}

/** Holds Codex's coordination in the checked homes through rollout preparation and the replacement launch. */
export async function holdIdleWindowsWriterExclusion(
  dirs: string[],
  threadIds: readonly string[]
): Promise<ThreadLockFoldersHold | null> {
  if (dirs.length === 0) {
    return null
  }
  // The existing probe watchdog bounds the wait for another writer to finish.
  if ((await probeWindowsCodexThreadWriter(dirs, [...threadIds], 'wait')) !== 'idle') {
    return null
  }
  const hold = await holdThreadLockFolders(dirs, undefined, threadIds)
  if (!hold) {
    return null
  }
  if (await anyThreadLockFile(dirs, threadIds)) {
    await hold.release()
    return null
  }
  return hold
}

async function anyThreadLockFile(
  dirs: readonly string[],
  threadIds: readonly string[]
): Promise<boolean> {
  for (const dir of dirs) {
    for (const threadId of threadIds) {
      try {
        await lstat(join(dir, `${threadId}.lock`))
        return true
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          return true
        }
      }
    }
  }
  return false
}
