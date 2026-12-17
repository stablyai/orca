import { watch } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import {
  decideWindowsInstallLockHold,
  isProcessAlive,
  parseWindowsInstallLockPid,
  SERVE_SUPERVISOR_HEARTBEAT_MS,
  windowsInstallLockPath,
  windowsLocalAppDataRoot
} from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import type { ServeBundlePark } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-park'

const PARK_POLL_MS = 1_000
const RESTART_RETRY_MIN_MS = 5_000
const RESTART_RETRY_MAX_MS = 5 * 60_000

type OrcadBrowserHelper = {
  pid: () => number | null
  start: (signal: AbortSignal) => Promise<void>
  stop: () => Promise<void>
}

export type OrcadBrowserInstallParkHandle = Omit<ServeBundlePark, 'holds'> & {
  holds: () => boolean | Promise<boolean>
  /** When set, steady idle watches directory changes instead of polling; polling runs only while parked. */
  watch?: (onChange: () => void, onError: () => void) => Promise<(() => void) | null>
}

type OrcadBrowserInstallPark = { close: () => Promise<void> }

async function readWindowsInstallLock(
  lockPath: string
): Promise<{ pid: number; mtimeMs: number } | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(lockPath, 'r')
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size === 0 || stat.size > 64) {
      return null
    }
    const pid = parseWindowsInstallLockPid(await handle.readFile('utf8'))
    return pid === null ? null : { pid, mtimeMs: stat.mtimeMs }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

async function watchWindowsInstallLock(
  lockPath: string,
  onChange: () => void,
  onError: () => void
): Promise<(() => void) | null> {
  const dir = dirname(lockPath)
  const lockName = basename(lockPath).toLowerCase()
  try {
    await mkdir(dir, { recursive: true })
    const watcher = watch(dir, { persistent: false }, (_event, filename) => {
      if (!filename || String(filename).toLowerCase() === lockName) {
        onChange()
      }
    })
    watcher.on('error', () => {
      watcher.close()
      onError()
    })
    return () => watcher.close()
  } catch {
    return null
  }
}

/** Open the async Windows NSIS install lock for orcad's browser sidecar; null off Windows. */
export function openWindowsBrowserInstallPark(input: {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  now?: () => number
}): OrcadBrowserInstallParkHandle | null {
  if ((input.platform ?? process.platform) !== 'win32') {
    return null
  }
  const lockPath = windowsInstallLockPath(windowsLocalAppDataRoot(homedir(), input.env))
  const now = input.now ?? Date.now
  return {
    heartbeat: () => {},
    unregister: () => {},
    pendingPark: () => null,
    ack: () => {},
    holds: async () => {
      const lock = await readWindowsInstallLock(lockPath)
      return (
        decideWindowsInstallLockHold(lock, {
          now: now(),
          installerAlive: lock ? isProcessAlive(lock.pid) : false
        }) === 'hold'
      )
    },
    watch: (onChange, onError) => watchWindowsInstallLock(lockPath, onChange, onError)
  }
}

/** Stop installed-app helpers while a desktop install replaces the app, then restart from the new build.
 * Stale heartbeats refuse installation rather than stopping a wedged owner’s helper. */
export function watchOrcadBrowserInstallPark(
  helper: OrcadBrowserHelper,
  deps: {
    park: OrcadBrowserInstallParkHandle
    /** The helper was never started because an install held the bundle. */
    parked?: boolean
    setRepeating?: (callback: () => void, ms: number) => () => void
    now?: () => number
    log?: (message: string, error: unknown) => void
  }
): OrcadBrowserInstallPark {
  const { park } = deps
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((message, error) => console.warn(message, error))
  const setRepeating = deps.setRepeating ?? setRepeatingTimer
  const acked = new Set<string>()
  // Retain parked state until restart succeeds so failures retry.
  let parked = deps.parked ?? false
  let restartAt = 0
  let restartDelayMs = RESTART_RETRY_MIN_MS
  let closed = false
  let restarting: AbortController | null = null
  let inFlight: Promise<void> | null = null
  let activeTick: Promise<void> | null = null
  let pendingRecheck = false
  let recheckAfterInFlight = false
  let cancelPoll: (() => void) | null = null
  let unwatch: (() => void) | null = null
  let watchSetup: Promise<void> | null = null
  let eventDriven = false
  let lastBeat: { pid: number | null | undefined; at: number } = { pid: undefined, at: 0 }

  const ensurePolling = (): void => {
    if (!closed && cancelPoll === null) {
      cancelPoll = setRepeating(tick, PARK_POLL_MS)
    }
  }

  const stopPollingIfEventDriven = (): void => {
    if (eventDriven && cancelPoll !== null) {
      cancelPoll()
      cancelPoll = null
    }
  }

  const beat = (pid: number | null): void => {
    if (closed) {
      return
    }
    if (pid !== lastBeat.pid || now() - lastBeat.at >= SERVE_SUPERVISOR_HEARTBEAT_MS) {
      park.heartbeat(pid)
      lastBeat = { pid, at: now() }
    }
  }

  const run = (operation: () => Promise<void>): void => {
    inFlight = operation()
      .catch((error: unknown) => log('[orcad] Browser install park step failed:', error))
      .finally(() => {
        inFlight = null
        if (recheckAfterInFlight && !closed) {
          recheckAfterInFlight = false
          tick()
        }
      })
  }

  const restart = async (): Promise<void> => {
    const controller = new AbortController()
    restarting = controller
    try {
      await helper.start(controller.signal)
      if (controller.signal.aborted || closed) {
        await helper.stop()
        return
      }
      parked = false
      restartDelayMs = RESTART_RETRY_MIN_MS
      stopPollingIfEventDriven()
    } catch (error) {
      if (controller.signal.aborted) {
        return
      }
      restartAt = now() + restartDelayMs
      restartDelayMs = Math.min(restartDelayMs * 2, RESTART_RETRY_MAX_MS)
      throw error
    } finally {
      restarting = null
    }
  }

  const step = async (): Promise<void> => {
    if (closed) {
      return
    }
    if (inFlight) {
      if (eventDriven) {
        recheckAfterInFlight = true
      }
      // Capture before await: restart() may settle and clear restarting while holds() resolves.
      const controller = restarting
      if (controller && (park.pendingPark() || (await park.holds()))) {
        controller.abort()
        if (!inFlight && !closed) {
          pendingRecheck = true
        }
      }
      // Slow stop/start must not make registration appear abandoned.
      beat(helper.pid())
      return
    }
    const pending = park.pendingPark()
    const attemptId = pending && !acked.has(pending.attemptId) ? pending.attemptId : null
    // Unacknowledged committed installs still require the helper to stop.
    if (attemptId !== null || (!parked && (await park.holds()))) {
      if (closed) {
        return
      }
      parked = true
      ensurePolling()
      // New installs bypass old restart-failure backoff.
      restartAt = 0
      restartDelayMs = RESTART_RETRY_MIN_MS
      run(async () => {
        await helper.stop()
        beat(null)
        if (attemptId !== null && !closed) {
          acked.add(attemptId)
          park.ack(attemptId)
        }
      })
      return
    }
    if (parked && now() >= restartAt && !(await park.holds())) {
      if (closed) {
        return
      }
      run(restart)
      return
    }
    if (!parked) {
      stopPollingIfEventDriven()
    }
    beat(helper.pid())
  }

  const tick = (): void => {
    if (closed) {
      return
    }
    if (activeTick) {
      pendingRecheck = true
      return
    }
    activeTick = step()
      .catch((error: unknown) => log('[orcad] Browser install park check failed:', error))
      .finally(() => {
        activeTick = null
        if (pendingRecheck && !closed) {
          pendingRecheck = false
          tick()
        }
      })
  }

  if (park.watch) {
    if (parked) {
      ensurePolling()
    }
    watchSetup = park
      .watch(tick, () => {
        unwatch = null
        eventDriven = false
        ensurePolling()
      })
      .then((stopWatch) => {
        if (closed) {
          stopWatch?.()
          return
        }
        if (stopWatch) {
          unwatch = stopWatch
          eventDriven = true
          if (!parked && !inFlight) {
            stopPollingIfEventDriven()
          }
          // Catch a lock written before fs.watch attached.
          tick()
        } else {
          ensurePolling()
        }
      })
      .catch(() => {
        if (!closed) {
          ensurePolling()
        }
      })
  } else {
    ensurePolling()
  }
  beat(helper.pid())
  return {
    close: async () => {
      closed = true
      cancelPoll?.()
      cancelPoll = null
      unwatch?.()
      unwatch = null
      restarting?.abort()
      await watchSetup
      await activeTick
      await inFlight
      park.unregister()
    }
  }
}

function setRepeatingTimer(callback: () => void, ms: number): () => void {
  const timer = setInterval(callback, ms)
  timer.unref?.()
  return () => clearInterval(timer)
}
