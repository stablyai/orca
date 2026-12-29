import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { daemonRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'

// Two misses this far apart: long enough for a folder that is being moved or restored to come back.
const FIRST_CHECK_MS = 5 * 60_000
const MAX_CHECK_MS = 60 * 60_000

export type AbandonedProfileWatchOptions = {
  tokenPath: () => string
  endpointLost: () => boolean
  headlessTestProfile?: string
  /** Nobody is connected, starting work or handing over. */
  canRetire: () => boolean
  onAbandoned: () => void
  isFolderMissing?: (folder: string) => Promise<boolean>
}

/**
 * An open shell keeps a daemon alive after it loses its endpoint. Once the profile folder is gone too, no app
 * can reach or restore those sessions, so they would run until the machine restarts.
 */
export class DaemonAbandonedProfileWatch {
  private pending: { folder: string; timer: ReturnType<typeof setTimeout> } | null = null
  private stopped = false

  constructor(private readonly options: AbandonedProfileWatchOptions) {}

  start(): void {
    if (this.stopped) {
      return
    }
    const folder = this.folderToCheck()
    if (this.pending?.folder === folder) {
      return
    }
    this.cancelPending()
    if (folder !== null) {
      this.schedule(folder, FIRST_CHECK_MS, false)
    }
  }

  stop(): void {
    this.stopped = true
    this.cancelPending()
  }

  private cancelPending(): void {
    if (this.pending) {
      clearTimeout(this.pending.timer)
      this.pending = null
    }
  }

  private schedule(folder: string, delayMs: number, missing: boolean): void {
    const timer = setTimeout(() => void this.check(delayMs, missing ? folder : null), delayMs)
    timer.unref()
    this.pending = { folder, timer }
  }

  private folderToCheck(): string | null {
    if (this.options.endpointLost()) {
      return dirname(this.options.tokenPath())
    }
    // A socket relocated to /tmp can outlive a deleted headless test profile.
    const path = this.options.headlessTestProfile?.trim()
    if (!path || !isAbsolute(path)) {
      return null
    }
    const profile = resolve(path)
    return dirname(this.options.tokenPath()) === daemonRuntimeDirFor(profile) ? profile : null
  }

  private async check(delayMs: number, missingFolder: string | null): Promise<void> {
    const { canRetire, onAbandoned, isFolderMissing = folderIsMissing } = this.options
    const pending = this.pending
    const folder = this.folderToCheck()
    if (folder === null) {
      this.pending = null
      return
    }
    const missing = (await isFolderMissing(folder)) && canRetire()
    // Endpoint loss can start a new watch while stat is in flight.
    if (this.stopped || this.pending !== pending) {
      return
    }
    this.pending = null
    if (this.folderToCheck() !== folder) {
      this.start()
      return
    }
    // A handover can move the daemon to another folder, which needs its own two checks.
    if (missing && missingFolder === folder) {
      this.stop()
      onAbandoned()
      return
    }
    const next =
      missing || pending?.folder !== folder ? FIRST_CHECK_MS : Math.min(delayMs * 2, MAX_CHECK_MS)
    this.schedule(folder, next, missing)
  }
}

async function folderIsMissing(folder: string): Promise<boolean> {
  try {
    await stat(folder)
    return false
  } catch (error) {
    // A permission or I/O error does not prove the folder is gone.
    return isFileMissing(error)
  }
}
