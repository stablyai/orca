import type {
  DaemonLaunchNote,
  DaemonLaunchNoteChange
} from '../protocol/daemon-launch-note-protocol'

/** Main's live launch here, so a reattach after a main restart can re-arm it.
 * Why no output scan: a finish while main is down is caught by reattach's foreground check. */
export class SessionLaunchNote {
  /** Undefined after a takeover from a daemon that sent none: main must not read that as an ended launch. */
  current: DaemonLaunchNote | null | undefined = null
  private startupPgid: number | null = null
  private pinnedPgid: number | null | undefined

  /** Setup commands may run first. The shell prompt after an exit must not erase the last job. */
  observeStartupOutput(pgid: number | null | undefined, shellPid: number): void {
    if (this.pinnedPgid === undefined && pgid && pgid !== shellPid) {
      this.startupPgid = pgid
    }
  }

  /** After input even a matching name may be a replacement. Null closes the window without a job. */
  beforeInput(): void {
    if (this.pinnedPgid === undefined) {
      this.pinnedPgid = this.startupPgid
    }
  }

  observeJob(note: DaemonLaunchNote, pgid: number): void {
    if (this.current === note && this.pinnedPgid === undefined) {
      this.pinnedPgid = pgid
    }
  }

  get forHandover(): DaemonLaunchNote | null | undefined {
    const note = this.current
    return note && note.handoverPgid === undefined
      ? { ...note, handoverPgid: this.pinnedPgid ?? null }
      : note
  }

  change(change: DaemonLaunchNoteChange, incarnationId: string): void {
    if ('arm' in change) {
      if (this.current && this.current.launchToken !== change.arm.launchToken) {
        this.pinnedPgid = null
      }
      this.current = change.arm
    } else if ('retireUnknown' in change) {
      // A tokenless retirement can only settle the same inherited, still unknown launch.
      if (this.current === undefined && change.retireUnknown === incarnationId) {
        this.current = null
      }
    } else if (this.current === undefined || change.retire === this.current?.launchToken) {
      this.current = null
      this.pinnedPgid = null
    }
  }
}
