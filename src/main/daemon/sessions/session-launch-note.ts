import type {
  DaemonLaunchNote,
  DaemonLaunchNoteChange
} from '../protocol/daemon-launch-note-protocol'

/** Main's live launch here, so a reattach after a main restart can re-arm it.
 * Why no output scan: a finish while main is down is caught by reattach's foreground check. */
export class SessionLaunchNote {
  /** Undefined after a takeover from a daemon that sent none: main must not read that as an ended launch. */
  current: DaemonLaunchNote | null | undefined = null
  private observedPgid: number | null = null

  observeJob(note: DaemonLaunchNote, pgid: number): void {
    if (this.current === note) {
      this.observedPgid ??= pgid
    }
  }

  get forHandover(): DaemonLaunchNote | null | undefined {
    const note = this.current
    return note && note.handoverPgid === undefined
      ? { ...note, handoverPgid: this.observedPgid }
      : note
  }

  change(change: DaemonLaunchNoteChange, incarnationId: string): void {
    if ('arm' in change) {
      if (this.current?.launchToken !== change.arm.launchToken) {
        this.observedPgid = null
      }
      this.current = change.arm
    } else if ('retireUnknown' in change) {
      // A tokenless retirement can only settle the same inherited, still unknown launch.
      if (this.current === undefined && change.retireUnknown === incarnationId) {
        this.current = null
      }
    } else if (this.current === undefined || change.retire === this.current?.launchToken) {
      this.current = null
    }
  }
}
