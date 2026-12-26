import type {
  DaemonLaunchNote,
  DaemonLaunchNoteChange
} from '../protocol/daemon-launch-note-protocol'

/** Main's live launch here, so a reattach after a main restart can re-arm it.
 * Why no output scan: a finish while main is down is caught by reattach's foreground check. */
export class SessionLaunchNote {
  /** Undefined after a takeover from a daemon that sent none: main must not read that as an ended launch. */
  current: DaemonLaunchNote | null | undefined = null

  change(change: DaemonLaunchNoteChange): void {
    if ('retire' in change) {
      if (change.retire === this.current?.launchToken) {
        this.current = null
      }
      return
    }
    this.current = change.arm
  }
}
