// Holding the lock means re-proving it on every heartbeat, not only at acquisition.
import { dirname, relative, isAbsolute } from 'node:path'
import { unlinkSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { refreshTopodLockTimestamp } from './topod-lock-timestamp'
import { startTopodLockHeartbeat } from './topod-lock-clone-machine'
import { readBoundedLockFile, readBoundedLockFileAsync } from './topod-instance-lock-reclaim'
import { hasErrorCode } from '../../daemon/endpoint/identity/daemon-process-inspection'
import {
  describeLockHolder,
  parseTopodInstanceLockRecord,
  type TopodLockRecord
} from './topod-instance-lock-record'
import type { TopodUnexpectedExit } from '../../../shared/remote-runtime/topod-lifecycle/topod-unexpected-exit'

export type TopodInstanceLock = {
  readonly path: string
  readonly record: TopodLockRecord
  readonly previousUnexpectedExit: TopodUnexpectedExit | null
  /** `keepUnexpectedExit` puts back the crashed run's record this lock reclaimed, so the next
   * start still reports that run; for one-shot tools that must not consume the notice. */
  release(options?: { keepUnexpectedExit?: boolean }): void
}

const ownedProfileLocks = new Map<string, TopodLockRecord>()

export function ownsTopodProfileDirectory(
  directory: string,
  required?: TopodInstanceLock
): boolean {
  for (const [path, record] of ownedProfileLocks) {
    const child = relative(dirname(path), directory)
    if (required && (record !== required.record || path !== required.path || child !== '')) {
      continue
    }
    if (child.startsWith('..') || isAbsolute(child)) {
      continue
    }
    const current = parseTopodInstanceLockRecord(readBoundedLockFile(path) ?? '')
    if (current?.nonce === record.nonce && current.pid === process.pid) {
      return true
    }
  }
  return false
}

type TopodLockBeat = 'held' | 'lost' | 'unproven'

async function lockIsAbsent(lockPath: string): Promise<boolean> {
  try {
    await stat(lockPath)
    return false
  } catch (error) {
    // Unstattable (e.g. a Windows delete-pending file) proves nothing; the next beat retries.
    return hasErrorCode(error, 'ENOENT')
  }
}

/**
 * Re-assert ownership: a removed lock lets the next starter in, so re-publish it or yield to its new holder.
 * A release can land at any await, so a released beat neither restores nor judges the lock.
 */
async function beatTopodInstanceLock(
  lockPath: string,
  record: TopodLockRecord,
  publish: () => boolean,
  isHeld: () => boolean
): Promise<TopodLockBeat> {
  let current = await readBoundedLockFileAsync(lockPath)
  if (current === null && (await lockIsAbsent(lockPath)) && isHeld()) {
    try {
      if (publish()) {
        console.warn(
          `[topod] The instance lock ${lockPath} was removed while topod ran; restored it.`
        )
        return 'held'
      }
    } catch (error) {
      console.warn('[topod] could not restore the removed instance lock:', error)
      return 'unproven'
    }
    // Another starter published between the read and the restore.
    current = await readBoundedLockFileAsync(lockPath)
  }
  if (!isHeld()) {
    return 'unproven'
  }
  const holder = parseTopodInstanceLockRecord(current ?? '')
  if (!holder) {
    // Starters refuse unreadable records, and torn ones show up as a new holder by the next beat.
    console.warn(`[topod] could not read the instance lock ${lockPath} to confirm ownership`)
    return 'unproven'
  }
  if (holder.nonce !== record.nonce) {
    console.error(
      `[topod] ${describeLockHolder(holder)} (pid ${holder.pid}) took over the instance lock ` +
        `${lockPath}.`
    )
    return 'lost'
  }
  refreshTopodLockTimestamp(lockPath, record, isHeld)
  return 'held'
}

export function holdTopodInstanceLock(
  lockPath: string,
  record: TopodLockRecord,
  publish: () => boolean,
  {
    previousUnexpectedExit,
    restoreReclaimedRecord,
    onExclusivityLost
  }: {
    previousUnexpectedExit: TopodUnexpectedExit | null
    /** Republishes the reclaimed record without overwriting a successor's lock. */
    restoreReclaimedRecord?: () => void
    onExclusivityLost: () => void
  }
): TopodInstanceLock {
  ownedProfileLocks.set(lockPath, record)
  let released = false
  let lost = false
  let beating = false
  const isHeld = (): boolean => !released && !lost
  const stopHeartbeat = startTopodLockHeartbeat(() => {
    // A beat still waiting on a slow disk is not stacked; the next tick after it re-proves ownership.
    if (beating) {
      return
    }
    beating = true
    void beatTopodInstanceLock(lockPath, record, publish, isHeld)
      .then((beat) => {
        if (beat === 'lost' && isHeld()) {
          lost = true
          if (ownedProfileLocks.get(lockPath) === record) {
            ownedProfileLocks.delete(lockPath)
          }
          stopHeartbeat()
          onExclusivityLost()
        }
      })
      .finally(() => {
        beating = false
      })
  })
  return {
    path: lockPath,
    record,
    previousUnexpectedExit,
    release: (options) => {
      if (released) {
        return
      }
      released = true
      if (ownedProfileLocks.get(lockPath)?.nonce === record.nonce) {
        ownedProfileLocks.delete(lockPath)
      }
      stopHeartbeat()
      // Re-read ownership before unlinking so a successor’s live runtime cannot be unlocked.
      const current = parseTopodInstanceLockRecord(readBoundedLockFile(lockPath) ?? '')
      if (!current || current.nonce !== record.nonce) {
        return
      }
      try {
        unlinkSync(lockPath)
      } catch {
        // Dead-PID leftovers can be reclaimed on the next start.
      }
      if (options?.keepUnexpectedExit && previousUnexpectedExit) {
        restoreReclaimedRecord?.()
      }
    }
  }
}
