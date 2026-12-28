import { stat } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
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
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  constructor(private readonly options: AbandonedProfileWatchOptions) {}

  start(): void {
    if (this.timer === null && !this.stopped && this.folderToCheck() !== null) {
      this.schedule(FIRST_CHECK_MS, null)
    }
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
    }
  }

  private schedule(delayMs: number, missingFolder: string | null): void {
    this.timer = setTimeout(() => void this.check(delayMs, missingFolder), delayMs)
    this.timer.unref()
  }

  private folderToCheck(): string | null {
    if (this.options.endpointLost()) {
      return dirname(this.options.tokenPath())
    }
    // A socket relocated to /tmp can outlive a deleted headless test profile.
    const profile = this.options.headlessTestProfile
    if (!profile || !isAbsolute(profile)) {
      return null
    }
    return dirname(this.options.tokenPath()) === daemonRuntimeDirFor(profile) ? profile : null
  }

  private async check(delayMs: number, missingFolder: string | null): Promise<void> {
    const { canRetire, onAbandoned, isFolderMissing = folderIsMissing } = this.options
    const folder = this.folderToCheck()
    if (folder === null) {
      this.timer = null
      return
    }
    const missing =
      (await isFolderMissing(folder)) && folder === this.folderToCheck() && canRetire()
    if (this.stopped) {
      return
    }
    // A handover can move the daemon to another folder, which needs its own two checks.
    if (missing && missingFolder === folder) {
      this.stop()
      onAbandoned()
      return
    }
    this.schedule(
      missing ? FIRST_CHECK_MS : Math.min(delayMs * 2, MAX_CHECK_MS),
      missing ? folder : null
    )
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
