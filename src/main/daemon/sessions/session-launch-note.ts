import type {
  DaemonLaunchNote,
  DaemonLaunchNoteChange
} from '../protocol/daemon-launch-note-protocol'

/** Main's live launch here, so a reattach after a main restart can re-arm it.
 * Why no output scan: a finish while main is down is caught by reattach's foreground check. */
export class SessionLaunchNote {
  current: DaemonLaunchNote | null = null
  private startupPgid: number | null = null
  private pinnedPgid: number | null | undefined
  private agentPgid: number | undefined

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
    if (this.current !== note) {
      return
    }
    if (this.pinnedPgid === undefined) {
      this.pinnedPgid = pgid
    }
    if (this.pinnedPgid === pgid) {
      this.agentPgid = pgid
    }
  }

  /** Keep the token for retirement even when the original job couldn't be identified. */
  get forAttach(): DaemonLaunchNote | null {
    const note = this.current
    // Before first input the startup group is still available. A null pin deliberately rules it out.
    const pgid = this.pinnedPgid === undefined ? this.startupPgid : this.pinnedPgid
    if (note?.handoverPgid !== undefined) {
      return note.handoverPgid === this.agentPgid ? { ...note, launchPgidProven: true } : note
    }
    if (!note || !pgid) {
      return note
    }
    return {
      ...note,
      launchPgid: pgid,
      ...(pgid === this.agentPgid ? { launchPgidProven: true } : {})
    }
  }

  /** Null without an observed job: the next daemon could never prove the launch still runs. */
  get forHandover(): DaemonLaunchNote | null {
    const handoverPgid = this.current?.handoverPgid ?? this.pinnedPgid
    if (!this.current || !handoverPgid) {
      return null
    }
    const proven = handoverPgid === this.agentPgid
    return { ...this.current, handoverPgid, ...(proven ? { launchPgidProven: true } : {}) }
  }

  change(change: DaemonLaunchNoteChange): void {
    if ('retire' in change) {
      if (change.retire === this.current?.launchToken) {
        this.current = null
        this.pinnedPgid = null
      }
      return
    }
    if (this.current && this.current.launchToken !== change.arm.launchToken) {
      this.pinnedPgid = null
    }
    this.current = change.arm
  }
}
