// agent-browser's daemon counts only commands as activity, and Orca gives it an explicit idle
// timeout, so a take left without commands for that long would end with its daemon before
// `record stop` saves it. While a take runs, a read-only command lands shortly before then.

/** A take never stopped is kept alive this long at most, so a forgotten one can't record forever. */
export const RECORDING_KEEPALIVE_LIMIT_MS = 60 * 60 * 1000
// Lands this far ahead of retirement so a command still running on the page can finish first.
const MAX_KEEPALIVE_MARGIN_MS = 60_000

export type RecordingKeepaliveHost = {
  readonly idleTimeoutMs: number | null
  /** Undefined once the session is gone. */
  lastCommandAt(sessionName: string): number | undefined
  ping(sessionName: string): Promise<void>
}

type Take = { endsAt: number; timer?: ReturnType<typeof setTimeout> }

export class AgentBrowserRecordingKeepalive {
  private readonly takes = new Map<string, Take>()

  constructor(
    private readonly host: RecordingKeepaliveHost,
    private readonly now: () => number = Date.now
  ) {}

  /** A started take is kept alive; any `record stop` ends it, since even a failed stop leaves no take. */
  noteCommand(sessionName: string, args: readonly string[], ok: boolean): void {
    if (args[0] !== 'record') {
      return
    }
    if (args[1] === 'stop') {
      this.stop(sessionName)
    } else if (ok && (args[1] === 'start' || args[1] === 'restart')) {
      this.start(sessionName)
    }
  }

  stop(sessionName: string): void {
    const take = this.takes.get(sessionName)
    if (take) {
      clearTimeout(take.timer)
      this.takes.delete(sessionName)
    }
  }

  private start(sessionName: string): void {
    this.stop(sessionName)
    if (this.host.idleTimeoutMs === null) {
      return
    }
    const take: Take = { endsAt: this.now() + RECORDING_KEEPALIVE_LIMIT_MS }
    this.takes.set(sessionName, take)
    this.arm(sessionName, take)
  }

  private dueAt(lastCommandAt: number): number {
    const idle = this.host.idleTimeoutMs ?? 0
    return lastCommandAt + idle - Math.min(MAX_KEEPALIVE_MARGIN_MS, idle / 5)
  }

  // `since` counts a ping that just landed even if the session's clock did not move.
  private arm(sessionName: string, take: Take, since = 0): void {
    const last = this.host.lastCommandAt(sessionName)
    if (last === undefined) {
      this.stop(sessionName)
      return
    }
    take.timer = setTimeout(
      () => void this.fire(sessionName, take),
      Math.max(0, this.dueAt(Math.max(last, since)) - this.now())
    )
    take.timer.unref?.()
  }

  private async fire(sessionName: string, take: Take): Promise<void> {
    if (this.takes.get(sessionName) !== take) {
      return
    }
    const last = this.host.lastCommandAt(sessionName)
    if (last === undefined || this.now() >= take.endsAt) {
      this.stop(sessionName)
      return
    }
    let since = 0
    // A command since this was armed already reset the daemon's timer.
    if (this.dueAt(last) <= this.now()) {
      since = this.now()
      try {
        await this.host.ping(sessionName)
      } catch {
        // The session or its daemon is gone, so there is no take left to keep.
        if (this.takes.get(sessionName) === take) {
          this.stop(sessionName)
        }
        return
      }
    }
    if (this.takes.get(sessionName) === take) {
      this.arm(sessionName, take, since)
    }
  }
}
