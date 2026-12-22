import { isAgentBrowserReply } from '../helper-process/agent-browser-reply-error'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  extractBatchSteps,
  parseBatchStepTokens,
  resolveBatchOutcomeTokens
} from '../observation/agent-browser-passthrough-frame-scope'

// agent-browser's daemon counts only commands as activity, and Orca gives it an explicit idle
// timeout, so a take left without commands for that long would end with its daemon before
// `record stop` saves it. While a take may be running, a read-only command lands shortly before then.
//
// Orca can't always tell which take is recording: a start, restart or batch whose reply is lost
// may or may not have replaced it. So it tracks a session that may be recording, not a take: any
// command that may have started one restarts the hour, and the automatic stop, which acts on
// whatever is recording, never lands sooner than an hour after the newest possible start.

/** Orca stops and saves a take this long after the newest command that may have started it. */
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
  // Set once Orca decides to stop the take, so a retry still stops it rather than renewing.
  finishing?: boolean
  timer?: ReturnType<typeof setTimeout>
}

export class AgentBrowserRecordingKeepalive {
  private readonly takes = new Map<string, Take>()

  constructor(private readonly host: RecordingKeepaliveHost) {}

  /**
   * A start or restart that worked or whose reply was lost may have started a take, so it starts
   * tracking with a fresh hour. So does a batch, nested ones too, that may have run one: an
   * answered batch lists the steps that ran, so a start that `--bail` skipped doesn't count. If it
   * started nothing, tracking renews the session until that hour, when the stop finds no take and
   * ends it. Only a standalone stop the helper answered, whether it saved or found no take, ends
   * tracking early; an unanswered one leaves the take recording.
   */
  noteCommand(
    sessionName: string,
    args: readonly string[],
    outcome: RecordingCommandOutcome,
    result?: unknown
  ): void {
    if (args[0] === 'batch') {
      // Unlike a standalone start, a batch the helper refused may still have run steps first.
      if (batchMayStartTake(args, outcome === 'ok' ? result : undefined)) {
        this.start(sessionName)
      }
    } else if (startsTake(args)) {
      if (outcome !== 'refused') {
        this.start(sessionName)
      }
    } else if (args[0] === 'record' && args[1] === 'stop' && outcome !== 'unsent') {
      this.stop(sessionName)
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
      unsent: 0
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
    if (!take.finishing && Date.now() < take.endsAt && this.dueAt(last) > Date.now()) {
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
    if (this.host.lastCommandAt(sessionName) === undefined) {
      this.stop(sessionName)
      return
    }
    if (++take.unsent > MAX_UNSENT) {
      // Stuck or gone: stop retrying, and leave a trace, since the take may now end unsaved.
      console.warn('[agent-browser] Recording keepalive gave up after repeated failures:', error)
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
    if (!take.finishing && Date.now() < take.endsAt && this.admits(take)) {
      return RENEW
    }
    take.finishing = true
    return FINISH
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

function startsTake(args: readonly string[]): boolean {
  return args[0] === 'record' && (args[1] === 'start' || args[1] === 'restart')
}

// A batch's reply lists the steps that ran. Without one, any start or restart in it may have run.
function batchMayStartTake(args: readonly string[], result?: unknown): boolean {
  const { rawSteps, nonEmptySteps } = extractBatchSteps(args)
  if (!Array.isArray(result)) {
    return nonEmptySteps.some((step) => mayStartTake(parseBatchStepTokens(step)))
  }
  return result.some((outcome, index) => {
    const entry = isRecord(outcome) ? outcome : {}
    const tokens = resolveBatchOutcomeTokens(entry, index, rawSteps, nonEmptySteps)
    // A step that doesn't report failing may have run, and a nested batch that failed may still
    // have run a start before the step that failed.
    return entry.success !== false ? mayStartTake(tokens) : nestedBatchMayStartTake(tokens)
  })
}

function mayStartTake(tokens: readonly string[]): boolean {
  return startsTake(tokens) || nestedBatchMayStartTake(tokens)
}

function nestedBatchMayStartTake(tokens: readonly string[]): boolean {
  return tokens[0] === 'batch' && batchMayStartTake(tokens)
}
