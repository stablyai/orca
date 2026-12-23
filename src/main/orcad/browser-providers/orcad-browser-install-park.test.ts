import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SERVE_COMMIT_DEADLINE_MS,
  windowsInstallLockPath,
  windowsLocalAppDataRoot
} from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import {
  openWindowsBrowserInstallPark,
  watchOrcadBrowserInstallPark
} from './orcad-browser-install-park'

/** Fixed wall-clock timestamp so the lock-staleness test never depends on Date.now(). */
const LOCK_TIME_MS = 1_700_000_000_000

/** Above Linux pid_max (4194304) and macOS PID_MAX (99999); always reports ESRCH without spawning. */
const DEAD_PID = 2_000_000_000

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('Windows orcad browser install lock', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeLocalAppData(): { root: string; lockPath: string } {
    const root = mkdtempSync(join(tmpdir(), 'orca-win-install-lock-'))
    dirs.push(root)
    mkdirSync(join(root, 'Orca'), { recursive: true })
    return { root, lockPath: windowsInstallLockPath(root) }
  }

  it('holds only while a fresh lock names a live installer PID', async () => {
    const { root, lockPath } = makeLocalAppData()
    const env = { LOCALAPPDATA: root }

    expect(windowsLocalAppDataRoot('C:\\Users\\alice', {})).toBe('C:\\Users\\alice\\AppData\\Local')
    expect(openWindowsBrowserInstallPark({ platform: 'linux', env })).toBeNull()
    expect(openWindowsBrowserInstallPark({ platform: 'darwin', env })).toBeNull()

    const freshDate = new Date(LOCK_TIME_MS)
    const park = openWindowsBrowserInstallPark({
      platform: 'win32',
      env,
      now: () => LOCK_TIME_MS
    })
    expect(park).not.toBeNull()
    expect(await park!.holds()).toBe(false)

    writeFileSync(lockPath, String(process.pid))
    utimesSync(lockPath, freshDate, freshDate)
    expect(await park!.holds()).toBe(true)

    // A stale lock past the commit deadline releases even if the PID was recycled.
    const oldDate = new Date(LOCK_TIME_MS - SERVE_COMMIT_DEADLINE_MS - 1_000)
    utimesSync(lockPath, oldDate, oldDate)
    expect(await park!.holds()).toBe(false)

    // A dead installer PID releases immediately without waiting for the deadline.
    writeFileSync(lockPath, String(DEAD_PID))
    utimesSync(lockPath, freshDate, freshDate)
    expect(await park!.holds()).toBe(false)

    // Malformed or empty lock contents never hold.
    writeFileSync(lockPath, 'not-a-pid')
    utimesSync(lockPath, freshDate, freshDate)
    expect(await park!.holds()).toBe(false)

    // Restoring a live installer PID holds until the installer removes the lock.
    writeFileSync(lockPath, `${process.pid}\r\n`)
    utimesSync(lockPath, freshDate, freshDate)
    expect(await park!.holds()).toBe(true)
    rmSync(lockPath, { force: true })
    expect(await park!.holds()).toBe(false)
  })

  it('keeps zero idle timers on Windows, reacts via fs.watch, holds while locked, aborts slow restarts, and stops polling on recovery', async () => {
    const { root, lockPath } = makeLocalAppData()
    const rawPark = openWindowsBrowserInstallPark({
      platform: 'win32',
      env: { LOCALAPPDATA: root }
    })
    expect(rawPark).not.toBeNull()

    const watchAttached = deferred()
    let onHoldChecked: ((held: boolean) => void) | null = null
    const park = {
      ...rawPark!,
      holds: async () => {
        const held = await rawPark!.holds()
        onHoldChecked?.(held)
        return held
      },
      watch: async (onChange: () => void, onError: () => void) => {
        const stop = await rawPark!.watch!(onChange, onError)
        watchAttached.resolve()
        return stop
      }
    }

    const poll: { tick: (() => void) | null } = { tick: null }
    let pollsStarted = 0
    let pollsStopped = 0
    let runningPid: number | null = 9999
    let stops = 0
    let starts = 0
    let abortedStarts = 0

    const stopped = deferred()
    const firstRestartStarted = deferred()
    const firstRestartAborted = deferred()
    const secondRestartDone = deferred()
    const pollStopped = deferred()

    const watcher = watchOrcadBrowserInstallPark(
      {
        pid: () => runningPid,
        stop: async () => {
          stops++
          runningPid = null
          stopped.resolve()
        },
        start: (signal) => {
          starts++
          if (starts === 1) {
            firstRestartStarted.resolve()
            return new Promise<void>((_resolve, reject) => {
              signal.addEventListener('abort', () => {
                abortedStarts++
                firstRestartAborted.resolve()
                reject(new Error('aborted'))
              })
            })
          }
          runningPid = 10000
          secondRestartDone.resolve()
          return Promise.resolve()
        }
      },
      {
        park,
        setRepeating: (cb) => {
          pollsStarted++
          poll.tick = cb
          return () => {
            pollsStopped++
            poll.tick = null
            pollStopped.resolve()
          }
        }
      }
    )

    try {
      // Wait for real fs.watch setup and its initial catch-up check to finish.
      const initialCheck = deferred<boolean>()
      onHoldChecked = (held) => {
        onHoldChecked = null
        initialCheck.resolve(held)
      }
      await watchAttached.promise
      expect(await initialCheck.promise).toBe(false)
      expect(pollsStarted).toBe(0)
      expect(poll.tick).toBeNull()

      // Writing install.lock wakes the watcher via fs.watch with no poll timer running.
      writeFileSync(lockPath, String(process.pid))
      await stopped.promise
      // Drain microtasks so stop()'s finally() clears inFlight before the next manual poll tick.
      await new Promise((resolve) => setImmediate(resolve))
      expect(stops).toBe(1)
      expect(runningPid).toBeNull()
      // Polling turns on only while parked so crashed-installer PID death is still noticed.
      expect(pollsStarted).toBe(1)
      expect(poll.tick).not.toBeNull()

      // Ticking while the lock still holds must complete its holds() check without restarting.
      const heldCheck = deferred<boolean>()
      onHoldChecked = (held) => {
        onHoldChecked = null
        heldCheck.resolve(held)
      }
      poll.tick!()
      expect(await heldCheck.promise).toBe(true)
      expect(starts).toBe(0)

      // Removing install.lock triggers restart.
      rmSync(lockPath, { force: true })
      poll.tick?.()
      await firstRestartStarted.promise
      expect(starts).toBe(1)

      // A second install starting mid-restart aborts the slow restart.
      writeFileSync(lockPath, String(process.pid))
      poll.tick?.()
      await firstRestartAborted.promise
      await new Promise((resolve) => setImmediate(resolve))
      expect(abortedStarts).toBe(1)

      // Once the second install removes the lock, the helper restarts and polling turns back off.
      rmSync(lockPath, { force: true })
      poll.tick?.()
      await secondRestartDone.promise
      await pollStopped.promise
      expect(starts).toBe(2)
      expect(runningPid).toBe(10000)
      expect(pollsStopped).toBe(1)
      expect(poll.tick).toBeNull()
    } finally {
      await watcher.close()
    }
  })
})
