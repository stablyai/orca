import { isAgentBrowserReply } from '../helper-process/agent-browser-reply-error'
import { splitAgentBrowserCommandLine } from '../protocol/agent-browser-passthrough-arguments'

// agent-browser's daemon counts only commands as activity, and Orca gives it an explicit idle
// timeout, so a take left without commands for that long would end with its daemon before
// `record stop` saves it. While a take runs, a read-only command lands shortly before then.

/** Orca stops and saves a take this long after `record start`, so a forgotten take can't record forever. */
const RECORDING_LIMIT_MS = 60 * 60 * 1000
// Lands this far ahead of retirement so a command still running on the page can finish first.
const MAX_KEEPALIVE_MARGIN_MS = 60_000
// A renewal or stop that never reached the helper is tried again this soon, at most this often.
const RETRY_MS = 15_000
const MAX_UNSENT = 4
const RENEW: readonly string[] = ['get', 'url']
const FINISH: readonly string[] = ['record', 'stop']

/**
 * How a passthrough command ended: `ok`; `refused`, when the helper answered with an error; or
 * `unsent`, when it failed before the helper could answer (a spawn error or a timeout).
 */
type RecordingCommandOutcome = 'ok' | 'refused' | 'unsent'

type RecordingKeepaliveHost = {
  readonly idleTimeoutMs: number | null
  /** When the last command the helper answered started; undefined once the session is gone. */
  lastCommandAt(sessionName: string): number | undefined
  /** Calls `choose` in the page's turn and sends what it returns; null sends nothing. */
  send(sessionName: string, choose: () => readonly string[] | null): Promise<unknown>
  /** The admission check of the command starting the take; it throws once that is withdrawn. */
  captureAdmission(): () => void
}

type Take = {
  endsAt: number
  admit: () => void
  unsent: number
  // False once a start or restart may have replaced the take unseen: renew it, but never stop it.
  mayStop: boolean
  timer?: ReturnType<typeof setTimeout>
}

export class AgentBrowserRecordingKeepalive {
  private readonly takes = new Map<string, Take>()

  constructor(private readonly host: RecordingKeepaliveHost) {}

  /**
   * A started take is kept alive. A stop the helper answered ends it, whether it saved or found no
   * take; an unsent stop leaves the take recording, so it stays kept alive for the next stop.
   * A batch that records may stop or restart a take out of sight, so tracking ends with it.
   */
  noteCommand(
    sessionName: string,
    args: readonly string[],
    outcome: RecordingCommandOutcome
  ): void {
    if (args[0] === 'batch') {
      if (outcome !== 'unsent' && args.slice(1).some(isRecordStep)) {
        this.stop(sessionName)
      }
      return
    }
    if (args[0] !== 'record') {
      return
    }
    if (args[1] === 'stop') {
      if (outcome !== 'unsent') {
        this.stop(sessionName)
      }
    } else if (args[1] === 'start' || args[1] === 'restart') {
      if (outcome === 'ok') {
        this.start(sessionName)
      } else if (outcome === 'unsent') {
        const take = this.takes.get(sessionName)
        if (take) {
          take.mayStop = false
        }
      }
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
    const take: Take = {
      endsAt: Date.now() + RECORDING_LIMIT_MS,
      admit: this.host.captureAdmission(),
      unsent: 0,
      mayStop: true
    }
    this.takes.set(sessionName, take)
    this.arm(sessionName, take)
  }

  private isCurrent(sessionName: string, take: Take): boolean {
    return this.takes.get(sessionName) === take
  }

  /** When the next renewal is due; never without an idle timeout. */
  private dueAt(lastCommandAt: number): number {
    const idle = this.host.idleTimeoutMs
    if (idle === null) {
      return Infinity
    }
    return lastCommandAt + idle - Math.min(MAX_KEEPALIVE_MARGIN_MS, idle / 5)
  }

  // `since` counts a renewal that just landed even if the session's clock did not move.
  private arm(sessionName: string, take: Take, since = 0): void {
    const last = this.host.lastCommandAt(sessionName)
    if (last === undefined) {
      this.stop(sessionName)
      return
    }
    // Wakes at the limit too, so the take ends then rather than at the next renewal.
    const wakeAt = Math.min(this.dueAt(Math.max(last, since)), take.endsAt)
    take.timer = setTimeout(
      () => void this.fire(sessionName, take),
      Math.max(0, wakeAt - Date.now())
    )
    take.timer.unref?.()
  }

  private async fire(sessionName: string, take: Take): Promise<void> {
    if (!this.isCurrent(sessionName, take)) {
      return
    }
    const last = this.host.lastCommandAt(sessionName)
    if (last === undefined) {
      this.stop(sessionName)
      return
    }
    // A command since this was armed already reset the daemon's timer.
    if (Date.now() < take.endsAt && this.dueAt(last) > Date.now()) {
      this.arm(sessionName, take)
      return
    }
    let chosen: readonly string[] | null = null
    try {
      await this.host.send(sessionName, () => (chosen = this.choose(sessionName, take)))
    } catch (error) {
      if (this.isCurrent(sessionName, take)) {
        this.onSendFailed(sessionName, take, chosen, error)
      }
      return
    }
    take.unsent = 0
    if (chosen === FINISH) {
      this.stop(sessionName)
    } else if (chosen === RENEW && this.isCurrent(sessionName, take)) {
      this.arm(sessionName, take, Date.now())
    }
  }

  private onSendFailed(
    sessionName: string,
    take: Take,
    chosen: readonly string[] | null,
    error: unknown
  ): void {
    if (isAgentBrowserReply(error)) {
      // The helper answered: a refused stop found no take, and a refused renewal still counted.
      take.unsent = 0
      if (chosen === FINISH) {
        this.stop(sessionName)
      } else {
        this.arm(sessionName, take, Date.now())
      }
      return
    }
    // It never reached the helper, so the take may still be recording: try again shortly, and
    // not through `arm`, whose passed deadline would retry at once.
    if (this.host.lastCommandAt(sessionName) === undefined || ++take.unsent > MAX_UNSENT) {
      this.stop(sessionName)
      return
    }
    take.timer = setTimeout(() => void this.fire(sessionName, take), RETRY_MS)
    take.timer.unref?.()
  }

  // Chosen in the page's turn: a stop, restart or teardown queued ahead may have ended the take.
  private choose(sessionName: string, take: Take): readonly string[] | null {
    if (!this.isCurrent(sessionName, take)) {
      return null
    }
    if (Date.now() < take.endsAt && this.admits(take)) {
      return RENEW
    }
    if (take.mayStop) {
      return FINISH
    }
    this.stop(sessionName)
    return null
  }

  private admits(take: Take): boolean {
    try {
      take.admit()
      return true
    } catch {
      // Browser Use was withdrawn: end the capture now and keep what it recorded while allowed.
      return false
    }
  }
}

function isRecordStep(step: string): boolean {
  return step !== '--bail' && splitAgentBrowserCommandLine(step)[0] === 'record'
}
