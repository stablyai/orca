// agent-browser's daemon counts only commands as activity, and Orca gives it an explicit idle
// timeout, so a take left without commands for that long would end with its daemon before
// `record stop` saves it. While a take runs, a read-only command lands shortly before then.

/**
 * Orca stops renewing a take's session this long after `record start`, so a forgotten take
 * can't record forever. This ends the renewal, not the take: the session then idles out as
 * usual, an idle timeout after the page's last command.
 */
const RECORDING_KEEPALIVE_LIMIT_MS = 60 * 60 * 1000
// Lands this far ahead of retirement so a command still running on the page can finish first.
const MAX_KEEPALIVE_MARGIN_MS = 60_000

/**
 * How a passthrough command ended: `ok`; `refused`, when the helper answered with an error; or
 * `unsent`, when it failed before the helper could answer (a spawn error or a timeout).
 */
type RecordingCommandOutcome = 'ok' | 'refused' | 'unsent'

type RecordingKeepaliveHost = {
  readonly idleTimeoutMs: number | null
  /** Undefined once the session is gone. */
  lastCommandAt(sessionName: string): number | undefined
  /** Runs `beforeSend` in the page's turn and sends nothing when it returns false. */
  ping(sessionName: string, beforeSend: () => boolean): Promise<void>
  /** The admission check of the command starting the take; it throws once that is withdrawn. */
  captureAdmission(): () => void
}

type Take = { endsAt: number; admit: () => void; timer?: ReturnType<typeof setTimeout> }

export class AgentBrowserRecordingKeepalive {
  private readonly takes = new Map<string, Take>()

  constructor(private readonly host: RecordingKeepaliveHost) {}

  /**
   * A started take is kept alive. A stop the helper answered ends it, whether it saved or found no
   * take; an unsent stop leaves the take recording, so it stays kept alive for the next stop.
   */
  noteCommand(
    sessionName: string,
    args: readonly string[],
    outcome: RecordingCommandOutcome
  ): void {
    if (args[0] !== 'record') {
      return
    }
    if (args[1] === 'stop') {
      if (outcome !== 'unsent') {
        this.stop(sessionName)
      }
    } else if (outcome === 'ok' && (args[1] === 'start' || args[1] === 'restart')) {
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
    const take: Take = {
      endsAt: Date.now() + RECORDING_KEEPALIVE_LIMIT_MS,
      admit: this.host.captureAdmission()
    }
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
      Math.max(0, this.dueAt(Math.max(last, since)) - Date.now())
    )
    take.timer.unref?.()
  }

  private async fire(sessionName: string, take: Take): Promise<void> {
    if (this.takes.get(sessionName) !== take) {
      return
    }
    const last = this.host.lastCommandAt(sessionName)
    if (last === undefined || Date.now() >= take.endsAt) {
      this.stop(sessionName)
      return
    }
    let since = 0
    // A command since this was armed already reset the daemon's timer.
    if (this.dueAt(last) <= Date.now()) {
      since = Date.now()
      // Rechecked in the page's turn: a stop, restart or teardown queued ahead may have ended the take.
      const beforeSend = (): boolean => {
        if (this.takes.get(sessionName) !== take) {
          return false
        }
        take.admit()
        return true
      }
      try {
        await this.host.ping(sessionName, beforeSend)
      } catch {
        // Browser Use was withdrawn, or the session or its daemon is gone.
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
