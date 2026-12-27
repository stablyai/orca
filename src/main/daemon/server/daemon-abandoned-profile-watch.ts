import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'

// Two misses this far apart: long enough for a folder that is being moved or restored to come back.
const FIRST_CHECK_MS = 5 * 60_000
const MAX_CHECK_MS = 60 * 60_000

type AbandonedProfileWatchOptions = {
  tokenPath: () => string
  /** The endpoint is still lost and nobody is connected or starting work. */
  isUnreachable: () => boolean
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
    if (this.timer === null && !this.stopped) {
      this.schedule(FIRST_CHECK_MS, false)
    }
  }

  stop(): void {
    this.stopped = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
    }
  }

  private schedule(delayMs: number, wasMissing: boolean): void {
    this.timer = setTimeout(() => void this.check(delayMs, wasMissing), delayMs)
    this.timer.unref()
  }

  private async check(delayMs: number, wasMissing: boolean): Promise<void> {
    const {
      tokenPath,
      isUnreachable,
      onAbandoned,
      isFolderMissing = folderIsMissing
    } = this.options
    const missing = (await isFolderMissing(dirname(tokenPath()))) && isUnreachable()
    if (this.stopped) {
      return
    }
    if (missing && wasMissing) {
      this.stop()
      onAbandoned()
      return
    }
    this.schedule(missing ? FIRST_CHECK_MS : Math.min(delayMs * 2, MAX_CHECK_MS), missing)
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
